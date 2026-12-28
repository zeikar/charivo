# @charivo/tts

## 0.13.2

### Patch Changes

- Updated dependencies [9182371]
  - @charivo/core@0.48.0

## 0.13.1

### Patch Changes

- Updated dependencies [895414b]
  - @charivo/core@0.47.0

## 0.13.0

### Minor Changes

- 1f2ac65: `createWebTTSPlayer({ lang })` sets the lines' language (a BCP 47 tag) on every utterance, so a browser in another language picks a voice for it instead of reading every line in its own default voice.

## 0.12.2

### Patch Changes

- Updated dependencies [8e0b822]
  - @charivo/core@0.46.0

## 0.12.1

### Patch Changes

- Updated dependencies [1a8d8f8]
  - @charivo/core@0.45.0

## 0.12.0

### Minor Changes

- 12aa53b: Local TTS and speaking styles. `@charivo/tts/mlx-audio`, re-exported by
  `@charivo/server/mlx-audio`, adds `createMlxAudioTTSProvider` for a local
  mlx-audio server on Apple Silicon (Qwen3-TTS by default, streaming, no key).
  `TTSOptions.instructions` and `Character.voice.instructions` say how a line is
  spoken: the mlx-audio provider and OpenAI's `gpt-4o-mini-tts` use it, the remote
  player posts it to your route, and the Gemini and Web Speech players ignore it.

### Patch Changes

- Updated dependencies [36aebe5]
- Updated dependencies [12aa53b]
  - @charivo/core@0.44.0

## 0.11.5

### Patch Changes

- Updated dependencies [4241f3c]
  - @charivo/core@0.43.0

## 0.11.4

### Patch Changes

- Updated dependencies [4e245ba]
  - @charivo/core@0.42.0

## 0.11.3

### Patch Changes

- Updated dependencies [c85279f]
  - @charivo/core@0.41.0

## 0.11.2

### Patch Changes

- Updated dependencies [f21917b]
  - @charivo/core@0.40.0

## 0.11.1

### Patch Changes

- Updated dependencies [94938cb]
  - @charivo/core@0.39.0

## 0.11.0

### Minor Changes

- ebc4c1b: `@charivo/tts/web`: `speak()` now rejects with a timeout error if the browser never reports the end of an utterance (some browsers, such as Chrome with some voices, never fire `end` or `error`). Previously `speak()` never settled in that case. The deadline is a deliberately generous hang guard: 10 s plus 300 ms per character, with the per-character part divided by the utterance's rate (so rate 0.5 allows 600 ms per character). It keeps counting while speech is paused (`speechSynthesis.pause()`, or iOS pausing a background tab). On timeout the speech is cancelled before `speak()` rejects.

  A `speak()` that is superseded by a newer `speak()` or ended by `stop()` now resolves, and a late `end` or `error` event from it is ignored. Previously, on Chrome, it could reject with `TTS Error: interrupted` or `TTS Error: canceled`.

### Patch Changes

- b4bc9f3: Describe each package on npm by what it does for Live2D and Iki AI characters and which providers it supports, instead of only naming it as part of Charivo.
- 7eb2f54: `@charivo/tts/web`: `stop()` now also cancels an utterance the browser is still holding before it starts speaking (for example while Firefox loads voices). Previously it cancelled only while `speechSynthesis.speaking` was true, so a queued line could play after a stop.
- Updated dependencies [b4bc9f3]
  - @charivo/core@0.38.1

## 0.10.3

### Patch Changes

- Updated dependencies [9b354de]
  - @charivo/core@0.38.0

## 0.10.2

### Patch Changes

- Updated dependencies [62832d6]
  - @charivo/core@0.37.0

## 0.10.1

### Patch Changes

- b933829: Declare `engines: { node: ">=22.0.0" }`. These packages depend on the `openai`
  SDK v7, which requires Node 22, so the floor already applied — it was just
  reported against `openai` rather than against the charivo package that pulled
  it in. Declaring it makes the requirement visible on each package's npm page
  and checkable by the package manager, and replaces the prose that had started
  being copied into every install surface.

## 0.10.0

### Minor Changes

- ef509fd: Upgrade the `openai` dependency from `^4.47.1` to `^7.10.0`. `openai` is a
  regular dependency of these packages rather than a peer, so its `node >=22`
  engine requirement now reaches consumers transitively — that constraint, not
  any change to a charivo API, is why this is a minor.

  The SDK's own surface is otherwise unchanged for this repo: the `OpenAI.*` type
  namespace, `dangerouslyAllowBrowser`, `baseURL`, per-request `signal`, and the
  `chat.completions` / `audio.transcriptions` / `audio.speech` calls all behave as
  before, and no charivo type signature moves.

  One behavior does change. `ChatCompletionMessageToolCall` is now a union of the
  function and custom tool-call shapes, and only the function arm maps onto
  `LLMToolCall`. A tool call that declares a `type` other than `"function"` is
  rejected as an unsupported tool type rather than misreported as missing
  `function.name`; one that omits `type` altogether still resolves through the
  `function` checks, so a gateway that never sent the field keeps working. A
  non-string `function.arguments` is reported as unparsable instead of being
  coerced by `JSON.parse` and reported as the wrong reason.

## 0.9.1

### Patch Changes

- Updated dependencies [0758343]
  - @charivo/core@0.36.0

## 0.9.0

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

### Patch Changes

- Updated dependencies [26a0818]
  - @charivo/core@0.35.0

## 0.8.1

### Patch Changes

- cc9f3b9: Surface the reason a remote route rejected a request. The STT and TTS remote
  clients reported only the HTTP status line, so a provider rate limit or outage
  reached the caller as "Internal Server Error" with the route's own explanation
  discarded. All three remote clients now read the error body through a new
  `readResponseErrorMessage` helper in `@charivo/core`, which prefers a route's
  `details` field, falls back to `error`, then to the status line — and still
  propagates an abort or timeout that lands mid-body instead of flattening it
  into a message. This replaces the one-off copy that lived in the LLM client.
- 5633d4d: Stop mislabeling OpenAI TTS audio as WAV. The OpenAI player now declares
  `audio/mpeg`, which is what the API actually returns — `OpenAITTSProvider`
  sends `format: "wav"`, which is not the parameter the API reads (that is
  `response_format`), so it is ignored and the mp3 default came back under a WAV
  label. The remote player no longer hardcodes a container either: it adopts the
  `Content-Type` its endpoint reports, so a server backed by OpenAI (MPEG) and
  one backed by Gemini (WAV) are both labeled correctly.
- Updated dependencies [cc9f3b9]
  - @charivo/core@0.34.0

## 0.8.0

### Minor Changes

- 4374cb9: Add a `@charivo/tts/gemini` subpath with `createGeminiTTSProvider` and
  `createGeminiTTSPlayer`, wrapping Gemini's `models/{model}:generateContent`
  endpoint over `fetch` with a default model of `gemini-3.1-flash-tts-preview`
  and a default voice of `Kore`. The response's raw PCM is wrapped as a 16-bit
  WAV so existing players can consume it. The request goes out behind a fixed
  synthesis preamble, and a 5xx or a text-only answer is retried once inside the
  same `timeoutMs`, which defaults to 90s; a route behind `@charivo/tts/remote`
  must set `timeoutMs` below that player's fixed 30s so the server gives up
  first. `@charivo/server/gemini` re-exports `createGeminiTTSProvider` alongside
  the existing LLM and realtime providers. `TTSOptions.rate` and `pitch` are
  ignored: Gemini TTS has no speed or pitch parameter.

## 0.7.1

### Patch Changes

- Updated dependencies [8266797]
  - @charivo/core@0.33.0

## 0.7.0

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

### Patch Changes

- Updated dependencies [e5ea6b7]
  - @charivo/core@0.32.0

## 0.6.15

### Patch Changes

- Updated dependencies [21d19b3]
- Updated dependencies [9d9ba15]
  - @charivo/core@0.31.0

## 0.6.14

### Patch Changes

- Updated dependencies [03d3d46]
  - @charivo/core@0.30.0

## 0.6.13

### Patch Changes

- Updated dependencies [7884f77]
  - @charivo/core@0.29.0

## 0.6.12

### Patch Changes

- Updated dependencies [13c3c3b]
  - @charivo/core@0.28.0

## 0.6.11

### Patch Changes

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

- Updated dependencies [f2ddcbe]
- Updated dependencies [8dbacf9]
- Updated dependencies [8dbacf9]
  - @charivo/core@0.27.0

## 0.6.10

### Patch Changes

- Updated dependencies [1cb4c27]
- Updated dependencies [22a8f65]
  - @charivo/core@0.26.0

## 0.6.9

### Patch Changes

- Updated dependencies [7198359]
  - @charivo/core@0.25.0

## 0.6.8

### Patch Changes

- Updated dependencies [e1257cf]
  - @charivo/core@0.24.0

## 0.6.7

### Patch Changes

- f7caf22: Fixed hangs and a stale-event hazard when `stop()` interrupts an in-flight
  `speak()` call, for both playback modes:
  - Stateless-audio (the `generateAudio`-based "audio" playback mode): stopping
    a still-playing utterance left that `speak()` call's promise pending
    forever, because `stop()` clears the audio element's `onended`/`onerror`
    handlers before they can fire. `stop()` now settles that pending promise
    itself.
  - Web Speech mode: the player owns and settles that promise itself
    (`cancel()` triggers `onend`/`onerror`), but that callback can arrive late
    — even after a newer utterance has already replaced it — or never fire at
    all. `stop()` now also settles this path proactively, and a late-arriving
    callback from a canceled utterance can no longer end a session that has
    since moved on to a newer one.

  Both settle by resolving rather than rejecting: a deliberate stop is a
  cancellation, not a playback failure.

- Updated dependencies [f7caf22]
  - @charivo/core@0.23.0

## 0.6.6

### Patch Changes

- Updated dependencies [0727621]
  - @charivo/core@0.22.0

## 0.6.5

### Patch Changes

- 75174a1: Internal `@charivo/*` dependencies now publish as caret ranges (`workspace:^`) instead of exact pins (`workspace:*`), so a fresh install can dedupe this package against another compatible release of its `@charivo/*` dependencies instead of always nesting its own copy. While the workspace is on `0.x`, a caret range only spans patch releases of the same minor, so the full benefit lands once the affected packages reach `1.0.0` — installs mixing different `0.x` minors still nest separate copies today.

  Published tarballs also no longer include the `dist/metafile-*.json` build artifacts (esbuild bundle metadata used for internal build verification); they were never meant to ship to consumers.

- Updated dependencies [75174a1]
  - @charivo/core@0.21.0

## 0.6.4

### Patch Changes

- Updated dependencies [666a7d4]
- Updated dependencies [03559a9]
  - @charivo/core@0.20.0

## 0.6.3

### Patch Changes

- Updated dependencies [370dfdc]
  - @charivo/core@0.19.0

## 0.6.2

### Patch Changes

- Updated dependencies [5d949a9]
  - @charivo/core@0.18.0

## 0.6.1

### Patch Changes

- Updated dependencies [87ac34f]
  - @charivo/core@0.17.0

## 0.6.0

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

### Patch Changes

- Updated dependencies [f54cf31]
  - @charivo/core@0.16.0

## 0.5.1

### Patch Changes

- Updated dependencies [2a4656a]
  - @charivo/core@0.15.0

## 0.5.0

### Minor Changes

- af96cbc: Deduplicate the provider implementations shared by the modality packages and `@charivo/server`.

  **Additive — the modality subpaths now export their server-side providers.**
  `@charivo/llm/openai`, `@charivo/llm/openclaw`, `@charivo/tts/openai`, and `@charivo/stt/openai` each now export their provider factory, provider class, and provider config type (`createOpenAILLMProvider` / `OpenAILLMProvider` / `OpenAILLMConfig`, and the OpenClaw, TTS, and STT equivalents) alongside the browser client, player, and transcriber factories they already exported. `@charivo/server/openai` and `@charivo/server/openclaw` now re-export those same names instead of duplicating the implementations — every existing `@charivo/server` import keeps working, with names, shapes, and concrete factory return types unchanged. The realtime provider is still implemented in `@charivo/server`. No new provider implementation or class capability is introduced; the same four provider classes are now sourced from one place instead of two.

  `@charivo/llm/openclaw`'s `sessionKey` (pins a conversation to a gateway-side session) lives on the provider config only. It is deliberately absent from the client config: the client is driven by `LLMManager`, whose `clearHistory()` and character switch clear only local history and cannot rotate a pinned gateway session, so a reset conversation would silently continue on the gateway's old transcript.

  **Breaking — `@charivo/server`'s LLM/TTS/STT and realtime providers now throw `CharivoError` subclasses instead of plain `Error`s.**
  - SDK failures throw `CharivoProviderError` (`code: "CHARIVO_PROVIDER_ERROR"`). The SDK's message is preserved and the original error is kept on `cause`. The `"OpenAI LLM Error: …"` and `"OpenClaw LLM Error: …"` message prefixes are gone, and the TTS and STT providers now wrap SDK failures where they previously propagated them raw.
  - The realtime provider's HTTP failures (WebRTC session request, client secret request, invalid client secret response) also throw `CharivoProviderError`; the `"OpenAI Realtime Error: …"` message text is unchanged.
  - Request timeouts throw `CharivoTimeoutError` (`code: "CHARIVO_TIMEOUT_ERROR"`). This applies to the OpenAI LLM, TTS, STT, and realtime providers, which all have a 30s timeout; the OpenClaw provider has no timeout wrapper. The OpenAI LLM timeout message gains its provider prefix (`"request timed out after 30000ms"` → `"OpenAI LLM request timed out after 30000ms"`); the realtime timeout message is unchanged.
  - Constructing a provider in a browser without `dangerouslyAllowBrowser` throws `CharivoStateError` (`code: "CHARIVO_STATE_ERROR"`); the message text is unchanged. The realtime provider also throws `CharivoStateError` for invalid session requests (unsupported provider, transport, or adapter; missing SDP offer); those message texts are unchanged too.

  `CharivoError extends Error`, so `catch (e)` and `e.message` still work. Code that matches on the old message prefixes, or that checks `e.constructor === Error`, does not. For the realtime provider specifically, every message string is byte-identical to before this change, so only `instanceof` / `e.constructor === Error` checks are affected.

## 0.4.0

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

## 0.3.5

### Patch Changes

- Updated dependencies [f82ba6f]
  - @charivo/core@0.14.0

## 0.3.4

### Patch Changes

- 5a86dee: `stop()` cleanup now runs in `finally` so a player error no longer leaks audio/URL; explicit `pitch`/`volume` of `0` are now honored via nullish checks (plus `rate: 0` on the Web Speech path, where it clamps to the valid minimum).
- Updated dependencies [5a86dee]
  - @charivo/core@0.13.0

## 0.3.3

### Patch Changes

- Updated dependencies [8f7d277]
  - @charivo/core@0.12.0

## 0.3.2

### Patch Changes

- Updated dependencies [8826f2b]
  - @charivo/core@0.11.0

## 0.3.1

### Patch Changes

- Updated dependencies [79df4cc]
  - @charivo/core@0.10.0

## 0.3.0

### Minor Changes

- 7d6608f: Freeze the top-level Charivo API by adding symmetric `detachLLM()` /
  `detachRenderer()` coverage plus `dispose()`, and normalize public failures to
  typed `CharivoError` subclasses.

  Breaking change: public throws now use typed errors from `@charivo/core`
  instead of relying on generic `Error` strings. Consumers should switch from
  `error.message.includes(...)` checks to `instanceof CharivoError` or
  `error.code`.

### Patch Changes

- Updated dependencies [7d6608f]
  - @charivo/core@0.9.0

## 0.2.1

### Patch Changes

- Updated dependencies [3aa84ad]
  - @charivo/core@0.8.0

## 0.2.0

### Minor Changes

- defca13: Consolidate the public package surface into coarse modality packages and a subpath-only server package.

  This release removes the old fine-grained package names in favor of:
  - `@charivo/llm`
  - `@charivo/tts`
  - `@charivo/stt`
  - `@charivo/realtime`
  - `@charivo/render`
  - `@charivo/server`

  It also moves adapter/provider entrypoints to subpaths, keeps `@charivo/render-live2d` separate, and documents that consumers need `moduleResolution: "bundler" | "node16" | "nodenext"` for package subpath exports.

## 0.1.5

### Patch Changes

- Updated dependencies [c2e1cb8]
  - @charivo/core@0.7.0

## 0.1.4

### Patch Changes

- Updated dependencies [ec19d59]
  - @charivo/core@0.6.0

## 0.1.3

### Patch Changes

- Updated dependencies [18fd6e4]
  - @charivo/core@0.5.0

## 0.1.2

### Patch Changes

- Updated dependencies [ba07abf]
  - @charivo/core@0.4.0

## 0.1.1

### Patch Changes

- Updated dependencies [d773cca]
  - @charivo/core@0.3.0

## 0.1.0

### Minor Changes

- ca98036: Add explicit TTS player playback capabilities so `tts-core` can prefer
  `playbackMode` and `audioMimeType` over implicit detection. This also removes
  the old constructor-name and mime helper exports from `@charivo/tts-core`, so
  player implementations should declare their playback behavior explicitly.

### Patch Changes

- Updated dependencies [ca98036]
  - @charivo/core@0.2.0

## 0.0.2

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
