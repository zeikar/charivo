---
title: Architecture
sidebar_position: 3
---

# Architecture

Charivo keeps a strict package boundary between orchestration, managers,
browser runtimes, and server providers. The rest of this guide walks through
that split and how to navigate the repo.

## Dependency Direction

The dependency flow is intentionally simple:

```text
App
  -> brain adapters (@charivo/llm's cascade brain)
  -> @charivo/core (the body)
  -> modality packages
  -> browser implementations via subpath exports
  -> optional server providers behind API routes
```

The layers split the work of making a character talk:

| Layer | Owns | Package |
| --- | --- | --- |
| Body | speech floor, `perform` / `react` / `interrupt`, TTS, STT, rendering, event bus | `@charivo/core` (`Charivo`) |
| Arbiter | one winner per avatar channel, holds, release | `@charivo/render` (`RenderManager`) |
| Brain adapters | input, history, turn logic, when to call the body | `@charivo/llm` (cascade); `@charivo/realtime` is its own brain |
| App | queues, pacing, policy (the Director), remote brains | examples / user code |

In practice:

- `@charivo/core` owns the `Charivo` body, shared types, the event bus, and the
  brain port (`ConversationBrain`). It never imports `@charivo/llm` or
  `@charivo/realtime`
- modality packages own stateful feature logic
- browser runtime packages live on subpaths such as `@charivo/tts/remote` or `@charivo/realtime/openai`
- server providers live on `@charivo/server/*` subpaths, which keeps credential
  use and the realtime session bootstrap on the server side — see
  [Server Providers](#server-providers) for why most of them are implemented in
  the modality packages

Lower layers should not take on orchestration concerns from higher layers.

## Package Roles

### Core

- `@charivo/core`: the `Charivo` body. `perform()` shows and speaks a line,
  `react()` makes a non-verbal reaction without taking the floor, `interrupt()`
  stops speech, and `getFloor()` reports who holds playback (idle, a
  performance, or realtime). It also owns shared contracts, the event bus, and
  the brain port: `attachBrain(brain)` hosts any `ConversationBrain`.

### Manager Packages

- `@charivo/llm`: conversation lifecycle and message orchestration.
  `createCascadeBrain(llm)` wraps an `LLMManager` as the text-chat brain: it
  takes typed inputs through `submit()`, keeps history, and presents each reply
  through the body's `perform()`
- `@charivo/tts`: synthesis flow and lip-sync coordination
- `@charivo/stt`: recording and transcription lifecycle
- `@charivo/realtime`: realtime session state, tools, and in-place session updates
- `@charivo/render`: renderer lifecycle, mouse tracking, and visual bridge logic

Each manager wraps a runtime implementation behind a stable manager-facing API.

### Avatar Extensions

- `@charivo/avatar` (optional): catalog-constrained avatar
  expression/motion/gaze tools, instructions, and a result projector, built on
  `@charivo/core`'s neutral `ToolRegistration`/`ToolResultProjector`
  contracts. It bridges tool results into both `@charivo/realtime` and
  `@charivo/llm`, adjacent to but separate from either manager package. It
  also ships a text-driven director that classifies each spoken line and emits
  expression and motion events (no gaze) without tool calls — see [Avatar Control](./avatar.md).
  (Formerly published as
  `@charivo/realtime-avatar`.)

## Public API Contract

Charivo's public surface is factory-first: components are consumed through
interfaces, not concrete classes.

- Pluggable managers, clients, players, transcribers, and renderers are
  created via `create*` factories (e.g. `createRemoteLLMClient`,
  `createOpenAITTSPlayer`) and consumed through their interfaces
  (`LLMManager`, `TTSPlayer`, `RenderManager`, ...). Concrete
  implementation classes such as `RemoteLLMClient`, `OpenAITTSPlayer`,
  `ConsoleRenderer`, `Live2DRendererImpl`, and the `*Manager`
  implementations are never exported from a public entry point.
- `Charivo` is the single top-level body: it owns the instance
  lifecycle — wiring managers and a brain together via `attach*`, holding the
  event bus, and owning `dispose()`. `createCharivo(options)` is the factory-first way in,
  attaching the managers you supply and applying the character last; it returns
  an ordinary instance, so late `attach*` calls work on it just as they do on a
  hand-constructed one. The class itself remains exported — a partial exception
  to the rule above — because it predates the factory and direct construction
  stays supported, not because the factory is limited to up-front wiring.
- `CharivoError` and its subclasses (`CharivoStateError`,
  `CharivoTimeoutError`, `CharivoTransportError`, `CharivoProviderError`,
  `CharivoDisposeError`) are a second intentional exception: an error
  *taxonomy* to check with `isCharivoError`/`error.code`, not a constructible
  component.
- The server provider classes (`OpenAILLMProvider`, `OpenClawLLMProvider`,
  `GeminiLLMProvider`, `OpenAITTSProvider`, `GeminiTTSProvider`,
  `OpenAISTTProvider`, `GeminiSTTProvider`, `OpenAIRealtimeProvider`,
  `GeminiRealtimeProvider`, `MlxAudioTTSProvider`) are a third intentional exception, exported as
  concrete classes alongside their `create*Provider` factories: consumers rely
  on `instanceof` checks and on provider methods outside the narrow core
  interface (e.g. `OpenAITTSProvider.setModel`, absent from `TTSProvider`) — a
  contract `packages/server/__tests__/barrel.test.ts` pins. Separately, and not
  a "Node-only" restriction, the factories are also callable directly from a
  browser via `dangerouslyAllowBrowser` (the mlx-audio one, which holds no key,
  has no such guard), letting a local app or test skip
  standing up a server. `@charivo/server/*` exports all ten for server use;
  the two realtime providers are implemented directly there instead of in a
  modality package (see Server Providers below).
- Subclassing `Charivo` is unsupported; extend it through composition
  (attach managers, listen to events) rather than inheritance.
- The concrete event bus implementation is internal; `CharivoEventBus` and
  `CharivoEventEmitter` are the contract other code depends on.

## Browser Runtime Packages

For most apps, start with remote packages and only use browser-direct packages
when you explicitly want local development shortcuts or zero-server behavior.

### LLM

- `@charivo/llm/remote`
- `@charivo/llm/openai` — also exports the `createOpenAILLMProvider` server-side provider
- `@charivo/llm/openclaw` — also exports the `createOpenClawLLMProvider` server-side provider
- `@charivo/llm/gemini` — also exports the `createGeminiLLMProvider` server-side provider
- `@charivo/llm/stub`

### TTS

- `@charivo/tts/remote`
- `@charivo/tts/openai` — also exports the `createOpenAITTSProvider` server-side provider
- `@charivo/tts/gemini` — also exports the `createGeminiTTSProvider` server-side provider
- `@charivo/tts/mlx-audio` — the `createMlxAudioTTSProvider` server-side provider only; it has no browser player
- `@charivo/tts/web`

### STT

- `@charivo/stt/remote`
- `@charivo/stt/openai` — also exports the `createOpenAISTTProvider` server-side provider
- `@charivo/stt/gemini` — also exports the `createGeminiSTTProvider` server-side provider
- `@charivo/stt/web`
- `@charivo/stt/openai-realtime` — streaming transcriber; the app supplies the
  bootstrap function that owns credentials
- `@charivo/stt/gemini-live` — streaming transcriber over the Gemini Live
  websocket; the app supplies the bootstrap function that owns credentials

### Realtime

- `@charivo/realtime/remote`
- `@charivo/realtime/openai-agents`
- `@charivo/realtime/openai`
- `@charivo/realtime/gemini`

### Rendering

- `@charivo/render-live2d`
- `@charivo/render-iki`
- `@charivo/render/stub`

## Server Providers

Provider packages belong behind your own API routes:

- `@charivo/server/openai`
- `@charivo/server/openclaw`
- `@charivo/server/gemini`
- `@charivo/server/mlx-audio`

The LLM/TTS/STT providers under these subpaths are implemented in the
matching modality package (`@charivo/llm/openai`, `@charivo/llm/openclaw`,
`@charivo/llm/gemini`, `@charivo/tts/openai`, `@charivo/tts/gemini`,
`@charivo/tts/mlx-audio`, `@charivo/stt/openai`, `@charivo/stt/gemini`) and re-exported here; only the
realtime providers — OpenAI (ephemeral client-secret minting) and Gemini Live
(single-use ephemeral tokens carrying the whole session config) — are
implemented directly in `@charivo/server`.

That placement is deliberate, not an inverted layering: each of those modality
subpaths also ships a dev/testing browser client that wraps the same provider
instead of duplicating an HTTP client, so the provider has to live where that
client can reuse it — which is why `@charivo/server/*` is mostly re-exports.
Fresh reviews have misread this twice; it has been examined and upheld both
times, so treat it as settled unless the dev-client path itself is being
removed.

## Event Wiring

Charivo intentionally keeps two event contracts:

- `RenderManager` uses `setEventBus(...)`
- `TTSManager`, `STTManager`, `RealtimeManager`, and `LLMManager` use
  `setEventEmitter(...)` (optional on `LLMManager`; the cascade brain gives it
  one forwarding emitter that passes each event to the body attached at that
  moment)

This is deliberate.

- `RenderManager` subscribes to upstream events such as `tts:lipsync:update`, `avatar:expression`, `avatar:motion`, `avatar:gaze`, `avatar:release`, `performance:start`, and `performance:end`
- TTS, STT, realtime, and LLM managers mainly publish events back into core —
  for `LLMManager` that means `avatar:*`-style events from tool result
  projectors, not conversation events

Core and the brain emit the conversation and speech events:

- `floor:changed { floor }` whenever `getFloor()` changes
- `performance:start`, `performance:segment` (one per sentence of a streamed
  line) and `performance:end`, emitted by `perform()`. `performance:end` carries
  `status` (`completed`, `cancelled` or `failed`), `heardText` and `error`. A
  performance is the unit of speech; `tts:audio:start`, `tts:audio:end` and
  `tts:lipsync:update` come from the TTS manager
- `message:sent { message }` for every input a brain accepts (`user`, `event` or
  `direction`; filter on `message.type`), `message:received { message }` for a
  presented reply, and `turn:cancelled { turnId }` for each turn that settles
  cancelled

Do not normalize these contracts unless the public manager API is being
redesigned.

## Recommended Integration Model

For production browser apps:

- LLM: `@charivo/llm` + `@charivo/llm/remote` + `@charivo/server/openai` or `@charivo/server/gemini`
- TTS: `@charivo/tts` + `@charivo/tts/remote` + `@charivo/server/openai`, `@charivo/server/gemini`, or `@charivo/server/mlx-audio` (local)
- STT: `@charivo/stt` + `@charivo/stt/remote` + `@charivo/server/openai` or `@charivo/server/gemini`
- Realtime: `@charivo/realtime` + `@charivo/realtime/remote` + `@charivo/server/openai` or `@charivo/server/gemini`

Direct browser vendor packages are mainly for development, demos, and testing.

Browser-native packages are a separate option:

- `@charivo/tts/web`
- `@charivo/stt/web`

Use them when you want browser-only speech features and can accept browser
support differences.

## What Charivo Does Not Do

Charivo is the embodiment layer of an AI character: its voice, face, gaze,
motion, and the live conversation channel. Deciding what the character should
do, and remembering it, belongs to your application or to an agent runtime
that drives Charivo. These stay out of the packages on purpose:

- **Agent planning and long-running work**: planners, subagents, sandboxes,
  code execution, background tasks. Run them in an agent runtime and connect
  its replies through an LLM client. [LiveClaw](https://github.com/zeikar/liveclaw)
  does this with OpenClaw: its Electron main process runs
  `@charivo/server/openclaw`, and the renderer reaches it through a custom
  LLM client over IPC.
- **Deciding when to speak**: schedulers, idle-speech timers, attention or
  priority queues that decide whether an event becomes a line. Neither input
  path queues for you. In cascade mode, `brain.submit()` is latest-wins when
  the input responds, so a newer one cancels the turn in progress, and
  `perform()` interrupts the current line unless you pass `whenBusy: "reject"`. In realtime mode,
  `sendMessage()` is rejected while a response is in progress (see
  [Realtime](./realtime.md)). An app that feeds the character from several
  sources needs its own queue in front of it.
  [Examples VTuber](./examples-vtuber.md) builds one: a Director with a
  priority queue, pacing, and interrupts.
- **Persistent memory**: fact stores, summaries, retrieval across sessions.
  Charivo keeps the current session's conversation history in cascade mode
  (in realtime mode the provider keeps it), and nothing more. The Companion
  example keeps its long-term memory in app code and composes it into the
  session instructions.
- **Tool infrastructure beyond the turn**: Charivo runs the tool loop for the
  tools you register, the avatar tools included (see
  [Avatar Tool Calling](./llm.md#avatar-tool-calling) for its limits). It does
  not host MCP sessions, manage tool-server credentials, or enable
  provider-hosted tools such as web search or remote MCP.
- **Desktop or OS access**: file system, clipboard, notifications, input
  automation. Keep these in a privileged host process, such as an Electron
  main process, not in the renderer that runs Charivo.

## Repository Layout

```text
packages/
  core/
  charivo/
  avatar/
  llm/
  tts/
  stt/
  realtime/
  render/
  render-live2d/
  render-iki/
  server/
examples/
  web/
  companion/
  vtuber/
  iki-test/
docs/
  guide/
  history/
  images/
docs-site/
scripts/
```

- root `README.md`: project overview and top-level entry points
- `packages/`: the published library packages
- `examples/`: the three documented reference apps — [web](./examples-web.md) puts
  the LLM/TTS/STT client styles side by side, [companion](./examples-companion.md)
  is realtime-only with browser-local character memory, and
  [vtuber](./examples-vtuber.md) is an autonomous show with a Director that
  decides when the character speaks — plus `iki-test`, a private harness for
  `@charivo/render-iki`
- `docs-site/`: the site that publishes `docs/guide/`
- `docs/guide/`: integration guides and package selection help
- `docs/history/`: migrations, upgrade notes, and implementation history
- `scripts/`: repo tooling

## TypeScript Module Resolution

Charivo's public subpath imports require a module resolution mode that honors
package exports. Use one of:

- `moduleResolution: "bundler"`
- `moduleResolution: "node16"`
- `moduleResolution: "nodenext"`

## Related Guides

- [Choosing Packages](./choosing-packages.md)
- [Rendering](./rendering.md)
- [Examples Web](./examples-web.md)
