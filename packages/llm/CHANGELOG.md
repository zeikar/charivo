# @charivo/llm

## 0.21.0

### Minor Changes

- 9182371: The cascade brain does one thing at a time. A call made from a listener of its events takes effect in call order, once the call in progress is done: a nested `submit()` still returns its turn at once, but its `message:sent` and history write come after, and a retired turn's `turn:cancelled` comes before the nested turn's `message:sent`. A prepared turn takes its held reply before a `clearHistory()` or `setCharacter()` made from its own `message:sent` listener. Whether an `auto` input responds is decided at the call, so right after a nested `interrupt()` it is `silent`, since the floor still holds the line being cut.

  A prepared reply is compared with history itself, so writes made on the manager directly count too. The comparison is by message object: a custom `LLMManager` has to return the stored messages themselves from `getHistory()`, not copies, for `prepare()` to be of use. An outdated reply is still never performed. A finished one is requested again when history changes; one still being generated is now left to finish and requested again when the brain is next called or its live turn moves on (with several preparations, a finished one waits for another's outdated request too), and a `review` that writes to history while it runs no longer causes requests without end.
  - `dispose()` also lets go of the body and clears history at once: attach the brain again to use it further.
  - `review` is handed copies of the messages.
  - An `AbortSignal` aborts only while its request, including `review`, is under way, no longer after the reply is there.
  - `createCascadeBrain()` returns `Required<ConversationBrain>`, so `brain.prepare(...)` needs no `!`. Testing `if (brain.prepare)` on that type can be a TypeScript error.

### Patch Changes

- Updated dependencies [9182371]
  - @charivo/core@0.48.0

## 0.20.0

### Minor Changes

- 895414b: `ConversationBrain.prepare?(input)` generates and reviews the next reply while the live line is spoken, without retiring the live turn, and returns a `BrainPreparation { id, submit(), discard() }`. The cascade brain implements it: it builds the request once no live turn can still commit a reply and builds it again whenever it changes history, so a held reply always answers history as it stands. Nothing is prepared while tools are registered or for an input with a `replaceKey`; `submit()` then runs an ordinary turn.

  `review` is now also handed `input`, the `Message` the reply answers. Code that builds a `CascadeReviewInput` by hand has to add it.

### Patch Changes

- Updated dependencies [895414b]
  - @charivo/core@0.47.0

## 0.19.1

### Patch Changes

- 71d61cc: The character system prompt puts a full stop after a description that ends in a letter or digit, so it no longer runs into the personality as one sentence ("…that she is alive A girl with…"). A description ending any other way (a stop, a closing quote, an emoji) and the personality are left as written, and an empty description or personality no longer leaves a double space.

## 0.19.0

### Minor Changes

- 8e0b822: `LLMCallOptions` gains `input: { id, type }`, the message a request answers. `LLMManager` sets it on every request, tool rounds included, so for a brain turn `id` is the `BrainTurn.id` that `submit()` returned. `createRemoteLLMClient` sends it in the body as `input`, so a server can tell a user line from a direction or an event, and tie its reply to the turn that settles in the browser. Only an input that gets its own request carries it, and the browser sets it, so it is a label, not proof. Providers ignore it.

### Patch Changes

- Updated dependencies [8e0b822]
  - @charivo/core@0.46.0

## 0.18.0

### Minor Changes

- 1a8d8f8: The OpenAI LLM provider takes `baseURL`, to reach any OpenAI-compatible server such as a local model (Ollama, LM Studio, mlx-lm, llama.cpp), and `timeoutMs` (default 30 s, also given to the SDK so its own 10-minute limit can't cut a longer one short). `temperature: 0` is now sent as 0 instead of falling back to 0.7. `createRemoteLLMClient` takes `timeoutMs` too, so a browser can wait as long as a slow route does. Both refuse a `timeoutMs` that `setTimeout` can't honor (not positive, not finite, or over 2^31-1 ms). A timed-out request now always rejects with `CharivoTimeoutError`, even when the SDK's own abort error settles first.
- 1a8d8f8: `LLMProvider.generateResponse` and `generateResponseWithTools` take an optional `LLMCallOptions`, whose `signal` cancels the request: the OpenAI, Gemini and OpenClaw providers abort the SDK request and reject with the signal's reason, and their browser clients pass `LLMCallOptions` through, so an interrupted cascade turn stops a browser-side request too. A route can pass its own request's signal, so a turn the user cut off in the browser stops the model's work too (a local model server that runs one request at a time is freed for the next line).

### Patch Changes

- Updated dependencies [1a8d8f8]
  - @charivo/core@0.45.0

## 0.17.0

### Minor Changes

- 36aebe5: A line can have its own speaking style. `perform()` takes `instructions`, which
  replaces the character's `voice.instructions` for that performance, and a
  cascade brain's `review` can return `instructions` with the reply.

### Patch Changes

- Updated dependencies [36aebe5]
- Updated dependencies [12aa53b]
  - @charivo/core@0.44.0

## 0.16.0

### Minor Changes

- 4241f3c: Report LLM token usage. The OpenAI and Gemini providers and their dev clients
  take an `onUsage` listener, called once for each request the API answered with
  usage, with the new `LLMUsage` type from `@charivo/core`:
  `{ model, inputTokens, outputTokens, cachedInputTokens? }`. `outputTokens`
  includes reasoning and thinking tokens.

### Patch Changes

- Updated dependencies [4241f3c]
  - @charivo/core@0.43.0

## 0.15.0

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

### Patch Changes

- Updated dependencies [4e245ba]
  - @charivo/core@0.42.0

## 0.14.0

### Minor Changes

- 3045f91: The OpenAI LLM provider's default model `gpt-4.1-nano` has been retired by OpenAI (requests answer 404). The default is now `gpt-5.6-luna`, sent with `reasoning_effort: "none"` so function tools and a custom `temperature` keep working. The new `reasoningEffort` option sets `reasoning_effort` for other models; it is not sent unless set, except on the default model. Requests now send `max_completion_tokens` instead of `max_tokens`, which gpt-5 family models require. `@charivo/server/openai` re-exports the `OpenAIReasoningEffort` type.
- c85279f: Typed brain input. `Message.type` gains `direction` (a private stage cue from the app) and `event` (data from outside the app, with a required `Message.source`); `Message.source` also names a user turn's speaker. `BrainInput`, `BrainRespond` and `BrainHistoryPolicy` describe an input with its reply and history policies, and `resolveBrainInput()` in `@charivo/llm` maps one to its `Message` with per-kind defaults.

  The LLM converter now sends `system` history entries as `system` (they were sent as `assistant`), directions as `system` or, with `LLMManagerOptions.directionRole: "user"` (needed for Gemini), as prefixed `user` turns, and events as escaped, length-capped `user` data. A user turn that would open with either reserved marker is escaped. `addToHistory(message, { replaceKey })` replaces the entry stored under a key, `GenerateResponseOptions.ephemeral` shows a message for one request without storing it, and a reply that opens the history is no longer dropped from the prompt unless the history window cut it off. A pinned OpenClaw session no longer resends mid-history `system` messages every turn.

### Patch Changes

- Updated dependencies [c85279f]
  - @charivo/core@0.41.0

## 0.13.6

### Patch Changes

- Updated dependencies [f21917b]
  - @charivo/core@0.40.0

## 0.13.5

### Patch Changes

- Updated dependencies [94938cb]
  - @charivo/core@0.39.0

## 0.13.4

### Patch Changes

- b4bc9f3: Describe each package on npm by what it does for Live2D and Iki AI characters and which providers it supports, instead of only naming it as part of Charivo.
- Updated dependencies [b4bc9f3]
  - @charivo/core@0.38.1

## 0.13.3

### Patch Changes

- Updated dependencies [9b354de]
  - @charivo/core@0.38.0

## 0.13.2

### Patch Changes

- Updated dependencies [62832d6]
  - @charivo/core@0.37.0

## 0.13.1

### Patch Changes

- b933829: Declare `engines: { node: ">=22.0.0" }`. These packages depend on the `openai`
  SDK v7, which requires Node 22, so the floor already applied — it was just
  reported against `openai` rather than against the charivo package that pulled
  it in. Declaring it makes the requirement visible on each package's npm page
  and checkable by the package manager, and replaces the prose that had started
  being copied into every install surface.

## 0.13.0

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

## 0.12.0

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

### Patch Changes

- Updated dependencies [0758343]
  - @charivo/core@0.36.0

## 0.11.2

### Patch Changes

- Updated dependencies [26a0818]
  - @charivo/core@0.35.0

## 0.11.1

### Patch Changes

- cc9f3b9: Surface the reason a remote route rejected a request. The STT and TTS remote
  clients reported only the HTTP status line, so a provider rate limit or outage
  reached the caller as "Internal Server Error" with the route's own explanation
  discarded. All three remote clients now read the error body through a new
  `readResponseErrorMessage` helper in `@charivo/core`, which prefers a route's
  `details` field, falls back to `error`, then to the status line — and still
  propagates an abort or timeout that lands mid-body instead of flattening it
  into a message. This replaces the one-off copy that lived in the LLM client.
- 630e538: Abort the in-flight OpenAI LLM request when its 30s timeout fires. The timeout
  previously only raced the wrapper promise, so the SDK kept waiting and kept
  retrying after the caller had already been rejected. It now passes an
  `AbortController` signal to `chat.completions.create`, matching the Gemini
  provider.
- Updated dependencies [cc9f3b9]
  - @charivo/core@0.34.0

## 0.11.0

### Minor Changes

- a93620b: Add a `@charivo/llm/gemini` subpath with `createGeminiLLMProvider` and
  `createGeminiLLMClient`, wrapping Gemini's OpenAI-compatible endpoint
  (`https://generativelanguage.googleapis.com/v1beta/openai/`) with a default
  model of `gemini-3.5-flash-lite`. `@charivo/server/gemini` re-exports
  `createGeminiLLMProvider` alongside the existing realtime provider. Because
  `LLMToolCall` carries no thought signature, the provider resends tool-call
  history with Google's documented `skip_thought_signature_validator`
  placeholder on the first tool call of each assistant turn, which loses
  reasoning continuity across tool rounds.

## 0.10.7

### Patch Changes

- Updated dependencies [8266797]
  - @charivo/core@0.33.0

## 0.10.6

### Patch Changes

- 7bbb53c: Stop history pruning from stranding character replies. `generateResponse(...)`
  now trims to the exact bound and drops replies the eviction strands at the head,
  the same discipline `addToHistory(...)` already used. Previously the direct path
  pruned in turn-sized batches, so overlapping calls at a tight `maxHistoryTurns`
  rounded up and evicted both pending user messages, leaving a transcript of
  replies with nothing they answered.

## 0.10.5

### Patch Changes

- Updated dependencies [e5ea6b7]
  - @charivo/core@0.32.0

## 0.10.4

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

## 0.10.3

### Patch Changes

- Updated dependencies [03d3d46]
  - @charivo/core@0.30.0

## 0.10.2

### Patch Changes

- Updated dependencies [7884f77]
  - @charivo/core@0.29.0

## 0.10.1

### Patch Changes

- Updated dependencies [13c3c3b]
  - @charivo/core@0.28.0

## 0.10.0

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

### Patch Changes

- Updated dependencies [f2ddcbe]
- Updated dependencies [8dbacf9]
- Updated dependencies [8dbacf9]
  - @charivo/core@0.27.0

## 0.9.2

### Patch Changes

- Updated dependencies [1cb4c27]
- Updated dependencies [22a8f65]
  - @charivo/core@0.26.0

## 0.9.1

### Patch Changes

- Updated dependencies [7198359]
  - @charivo/core@0.25.0

## 0.9.0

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

### Patch Changes

- Updated dependencies [e1257cf]
  - @charivo/core@0.24.0

## 0.8.3

### Patch Changes

- Updated dependencies [f7caf22]
  - @charivo/core@0.23.0

## 0.8.2

### Patch Changes

- Updated dependencies [0727621]
  - @charivo/core@0.22.0

## 0.8.1

### Patch Changes

- 75174a1: Internal `@charivo/*` dependencies now publish as caret ranges (`workspace:^`) instead of exact pins (`workspace:*`), so a fresh install can dedupe this package against another compatible release of its `@charivo/*` dependencies instead of always nesting its own copy. While the workspace is on `0.x`, a caret range only spans patch releases of the same minor, so the full benefit lands once the affected packages reach `1.0.0` — installs mixing different `0.x` minors still nest separate copies today.

  Published tarballs also no longer include the `dist/metafile-*.json` build artifacts (esbuild bundle metadata used for internal build verification); they were never meant to ship to consumers.

- Updated dependencies [75174a1]
  - @charivo/core@0.21.0

## 0.8.0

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

### Patch Changes

- Updated dependencies [666a7d4]
- Updated dependencies [03559a9]
  - @charivo/core@0.20.0

## 0.7.2

### Patch Changes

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

- Updated dependencies [370dfdc]
  - @charivo/core@0.19.0

## 0.7.1

### Patch Changes

- Updated dependencies [5d949a9]
  - @charivo/core@0.18.0

## 0.7.0

### Minor Changes

- 87ac34f: Bring tool-based avatar control (expression / motion / gaze) to the text LLM path, sharing one tool architecture with realtime sessions.
  - New `@charivo/avatar` package: catalog-constrained avatar tool builders (`createAvatarControlTools`, `buildAvatarControlInstructions`, `createAvatarResultProjector`) depending only on `@charivo/core`, usable by both realtime and LLM sessions.
  - `@charivo/realtime-avatar` is deprecated and now re-exports `@charivo/avatar`; migrate imports (`RealtimeToolResultProjector` → core `ToolResultProjector`).
  - LLM contracts gain optional tool calling: `LLMClient.callWithTools` / `LLMProvider.generateResponseWithTools`, role-discriminated `LLMMessage`, `LLMToolCall`, `LLMToolResponse`. `LLMManager` gains a tool registry (`tools`, `resultProjectors`, `toolInstructions`, `defaultToolTimeoutMs` options plus `registerTool`/`unregisterTool`/`getRegisteredTools`/`setToolInstructions`/`setEventEmitter`) with a validated 3-round execution loop, `avatar:*` event projection, and `Charivo.attachLLM` emitter wiring. Tool turns are not persisted to history; tool-less usage is unchanged.
  - OpenAI/OpenClaw providers and the remote client implement tool calling with validated wire DTOs; the remote `/api/chat` protocol gains `tools` in the request and `toolCalls` in the response.
  - Core tool contracts generalized to neutral names (`ToolDefinition`/`ToolContext`/`ToolHandler`/`ToolRegistration`/`ToolResultProjector`) with shared `validateToolArguments`/`assertToolResultObject`; `Realtime*` tool names remain as deprecated interfaces/aliases.
  - Breaking (pre-1.0 minor): the `realtime:expression|motion|gaze` events are renamed to `avatar:expression|motion|gaze`; avatar helpers should be imported from `@charivo/avatar`.

### Patch Changes

- Updated dependencies [87ac34f]
  - @charivo/core@0.17.0

## 0.6.2

### Patch Changes

- Updated dependencies [f54cf31]
  - @charivo/core@0.16.0

## 0.6.1

### Patch Changes

- Updated dependencies [2a4656a]
  - @charivo/core@0.15.0

## 0.6.0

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

- af07e75: Fix OpenClaw agent targeting in the direct OpenClaw client.
  - **Behavior change:** the `x-openclaw-agent-id` header is now sent only when `agentId` is configured. It previously defaulted to `"main"`, which 400s on gateways that have no `main` agent. Omitting `agentId` now delegates to the gateway's configured default agent.
  - **Behavior change:** the default `model` is now `"openclaw/default"` (was `"openclaw"`). This value is an agent target, not a backend model name; `openclaw/default` is the documented stable alias.

  Note that `sessionKey` (added in `@charivo/server/openclaw`) is intentionally not offered here: this provider is driven by `LLMManager`, whose `clearHistory()` and character switch clear only local history and cannot rotate a pinned gateway session, so a reset conversation would silently continue on the old transcript.

## 0.5.0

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

## 0.4.3

### Patch Changes

- Updated dependencies [f82ba6f]
  - @charivo/core@0.14.0

## 0.4.2

### Patch Changes

- Updated dependencies [5a86dee]
  - @charivo/core@0.13.0

## 0.4.1

### Patch Changes

- Updated dependencies [8f7d277]
  - @charivo/core@0.12.0

## 0.4.0

### Minor Changes

- 2bd1689: Bound LLM manager history to the latest 40 turns by default. Existing consumers
  that rely on unbounded history can opt out with `maxHistoryTurns: null`.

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

## 0.0.8

### Patch Changes

- Updated dependencies [c2e1cb8]
  - @charivo/core@0.7.0

## 0.0.7

### Patch Changes

- Updated dependencies [ec19d59]
  - @charivo/core@0.6.0

## 0.0.6

### Patch Changes

- Updated dependencies [18fd6e4]
  - @charivo/core@0.5.0

## 0.0.5

### Patch Changes

- Updated dependencies [ba07abf]
  - @charivo/core@0.4.0

## 0.0.4

### Patch Changes

- Updated dependencies [d773cca]
  - @charivo/core@0.3.0

## 0.0.3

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
