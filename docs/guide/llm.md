---
title: LLM
sidebar_position: 6
---

# LLM

Charivo's LLM layer is built from two pieces:

- `@charivo/llm` for conversation state, and `createCascadeBrain` to turn that
  state into a brain `Charivo` can host
- an `LLMClient` implementation for transport

For production browser apps, pair `@charivo/llm` with `@charivo/llm/remote`
and a server route backed by a provider package.

## Recommended Stack

```text
@charivo/llm
@charivo/llm/remote
your /api/chat route
@charivo/server/openai
```

This keeps the browser client simple and vendor credentials on the server.

## Basic Setup

```ts
import { createCharivo } from "@charivo/core";
import { createCascadeBrain, createLLMManager } from "@charivo/llm";
import { createRemoteLLMClient } from "@charivo/llm/remote";

const charivo = createCharivo({
  brain: createCascadeBrain(
    createLLMManager(createRemoteLLMClient({ apiEndpoint: "/api/chat" })),
  ),
  character: {
    id: "hiyori",
    name: "Hiyori",
    personality: "Cheerful and helpful assistant",
  },
});

const turn = charivo.getBrain()!.submit({ kind: "user", text: "Hello" });
const result = await turn.done;
```

The brain generates the reply and hands it to the body's `perform()`, which
renders and speaks it. `turn.done` never rejects: a failure is a `failed`
result with the `stage` (`generate`, `render` or `tts`) and a typed
`CharivoError`. `turn.cancel()` or `brain.interrupt()` cancels a turn, and
`brain.clearHistory()` / `brain.getHistory()` reach the manager's history.

`createCharivo` applies the character after attaching, so it reaches the brain,
rendering, and realtime managers together. When you attach by hand instead,
call `charivo.setCharacter(...)` after the `attach*` calls to keep that
character state aligned.

## Client Choices

### Remote

- `@charivo/llm/remote`
- best default for production browser apps
- expects your route to receive `messages` and return `{ success, message }`

### Direct OpenAI

- `@charivo/llm/openai`
- useful for local development and testing
- exposes credentials to the browser

### Direct Gemini

- `@charivo/llm/gemini`
- useful for local development and testing
- exposes credentials to the browser

### Direct OpenClaw

- `@charivo/llm/openclaw`
- useful when your app targets an OpenClaw deployment directly
- best treated as a development or trusted-environment option unless browser access is intentional

### Stub

- `@charivo/llm/stub`
- useful for UI work, deterministic demos, and tests

## Provider Choices

Remote clients pair with provider packages on the server:

- `@charivo/server/openai`
- `@charivo/server/openclaw`
- `@charivo/server/gemini` — Gemini 3 rejects a resent tool-call turn that
  lacks a thought signature, so this provider sends Google's documented
  `skip_thought_signature_validator` placeholder on the first tool call of
  each turn, and reasoning continuity across tool rounds is lost

Minimal OpenAI route shape:

```ts
const provider = createOpenAILLMProvider({
  apiKey: process.env.OPENAI_API_KEY!,
  model: "gpt-5.6-luna",
});

const text = await provider.generateResponse(messages);
```

The OpenAI provider defaults to `gpt-5.6-luna` and sends it with
`reasoning_effort: "none"`: in chat completions that model accepts function
tools and a custom `temperature` only with reasoning off. For another gpt-5
family model, set `reasoningEffort` yourself (`"none"` if you use tools);
models without reasoning, such as `gpt-4.1-mini`, reject the parameter, so it
is not sent for them unless you set it.

To run a local model, point the OpenAI provider at any OpenAI-compatible server
(Ollama, LM Studio, mlx-lm, llama.cpp) with `baseURL`. Such a server checks no
key, so any non-empty `apiKey` will do, and a local model can need more than
the 30 s default `timeoutMs` (a positive number of ms; there is no "never"):

```ts
const provider = createOpenAILLMProvider({
  apiKey: "local",
  baseURL: "http://127.0.0.1:11434/v1",
  model: "qwen3:8b",
  timeoutMs: 120_000,
});
```

Give `createRemoteLLMClient` a matching `timeoutMs` in the browser, since it
otherwise gives up after 30 s on its own.

To count tokens, pass `onUsage` to the OpenAI or Gemini provider:

```ts
const provider = createOpenAILLMProvider({
  apiKey: process.env.OPENAI_API_KEY!,
  onUsage: ({ model, inputTokens, outputTokens, cachedInputTokens }) => {
    console.log({ model, inputTokens, outputTokens, cachedInputTokens });
  },
});
```

It is called once for each request the API answered with usage, and is not
awaited. `outputTokens` includes reasoning or thinking tokens the reply never
shows, and `cachedInputTokens` is absent when the API does not report it. A
request that times out or gets no answer reports nothing even if the API bills
it, and the OpenClaw provider does not report usage.

## What `@charivo/llm` Owns

- message history
- character-aware prompt building
- response generation through an injected client
- the cascade brain: input policies, latest-wins turns and presentation through
  the body

The client is replaceable. The manager remains the stable place for
conversation state.

## Avatar Tool Calling

`LLMManager` can drive `@charivo/avatar`'s tools the same way
`RealtimeManager` does, on top of the recommended remote stack. For what belongs
in the catalog below — and how to establish what an expression id actually
means — see [Avatar Control](./avatar.md). The tool loop
turns on only when both a tool is registered and the client implements
`callWithTools` — `@charivo/llm/remote` does, provided your route forwards
`tools` to a provider's `generateResponseWithTools`. If the tool loop's extra
requests matter, the
[text-driven director](./avatar.md#text-driven-director) is the alternative.

```ts
import { createLLMManager } from "@charivo/llm";
import { createRemoteLLMClient } from "@charivo/llm/remote";
import {
  buildAvatarControlInstructions,
  createAvatarControlTools,
  createAvatarResultProjector,
} from "@charivo/avatar";

const catalog = {
  expressions: ["Smile", "Sad"],
  motions: { Idle: 2, TapBody: 2 },
  expressionDescriptions: { Smile: "happy or amused", Sad: "downcast or disappointed" },
  motionDescriptions: { Idle: ["resting", "shifting weight"], TapBody: ["waves hello", "folds her arms"] },
};

const manager = createLLMManager(
  createRemoteLLMClient({ apiEndpoint: "/api/chat" }),
  {
    tools: createAvatarControlTools(catalog),
    resultProjectors: [createAvatarResultProjector()],
    toolInstructions: buildAvatarControlInstructions(catalog),
  },
);

charivo.attachBrain(createCascadeBrain(manager));
```

`createCascadeBrain(...)` gives the manager the event emitter `resultProjectors`
need to turn successful tool calls into `avatar:expression` / `avatar:motion` /
`avatar:gaze` events, forwarding each one to the body attached at that moment;
a `RenderManager` on the same `Charivo` instance already listens for them. One
projection is held back: during a request the brain takes the
`avatar:expression` the tool chose (the last one wins) instead of emitting it,
and passes it to `perform()` as the reply's `affect`. The expression therefore
appears with the line, not during generation, and a `review` hook can replace
it. The `lookAt` gaze and the muted `playMotion` motion are emitted as they
happen. The emitter also publishes `tool:call` / `tool:result` /
`tool:error` around every tool execution — the events `RealtimeManager` emits
too, so tool activity stays observable from one place.

On the server side, your route needs to accept an optional `tools` array and
call the tool-calling variant of your provider whenever the request needs it —
that includes both a `tools`-carrying request (even `tools: []`, the terminal
round) and a plain request whose `messages` already contain a tool-call or
tool-result turn:

```ts
const { messages, tools } = parsedBody;
const needsTools = requiresToolCallingPath(parsedBody);

// The request's signal aborts when the browser does (a turn the user cut off),
// so the provider stops the model's work too.
const options = { signal: request.signal };
const result = needsTools
  ? await provider.generateResponseWithTools(messages, tools ?? [], options)
  : { content: await provider.generateResponse(messages, options) };

return NextResponse.json({
  success: true,
  message: result.content,
  toolCalls: "toolCalls" in result ? result.toolCalls : undefined,
});
```

The body also carries `input: { id, type }`, the message the request answers.
For a brain turn `type` is `"user"`, `"direction"` or `"event"`, and `id` is
the `BrainTurn.id` that `submit()` returned, so the browser can report the
turn's outcome under the same id. A route that keeps its own transcript can
use it to tell a user line from a cue, with these limits:

- Every tool round of a turn repeats the same `input`: write idempotently by
  `input.id`.
- `input` carries no text. The line is the last message before any assistant
  tool-call or tool turns, in its projected form (`speaker: text`, a direction
  prefixed as a stage direction, an event wrapped in `<event>`).
- Only an input that gets its own request arrives as `input`. A `silent` one,
  an `auto` one that didn't respond, and a turn superseded before its request
  started reach the server only inside a later request's `messages`, and only
  if they were kept in history; an ephemeral one never does.
- The browser sets it, like the rest of the body: it is a label, not proof,
  and ids are unique only within one page load.

See [`examples/web/src/app/api/chat-request.ts`](https://github.com/zeikar/charivo/blob/main/examples/web/src/app/api/chat-request.ts)
for the full request-parsing and validation this demo uses (`parseChatRequest`
and `requiresToolCallingPath`).

The tool loop runs at most 3 rounds before a final `tools: []` call forces a
text-only reply, and only the final assistant text is added to
`LLMManager`'s history — see [Tool Calling](https://github.com/zeikar/charivo/blob/main/packages/llm/README.md#tool-calling)
in the package README for the full round-cap and remote protocol details.

## History Retention

`LLMManager` keeps the latest 40 turns by default. A turn is one user message
plus one character response, so `getHistory()` and LLM client calls are bounded
to the latest 80 stored messages. This keeps long-running chat sessions from
growing memory and context cost without additional app code.

Override the limit with `createLLMManager(client, { maxHistoryTurns })`, or use
`maxHistoryTurns: null` for unbounded history.

Eviction trims to the exact bound and takes any reply it strands at the head
with it, so overlapping `generateResponse(...)` calls at a tight limit cannot
leave a transcript of replies that answer nothing.

Events and directions (see below) are stored messages too and count against
the same bound. When the window sent with a request cuts into the history and
lands on a reply, that reply is left out of the prompt; a reply that really
opens the history, such as one answering an ephemeral direction, is sent.

Realtime sessions maintain conversation state on the provider side and are not
affected by `maxHistoryTurns`.

## Typed Input

Not everything a character hears is a person talking. `Message.type` has five
values, and each reaches the model one way:

| `Message.type` | Role sent | Content sent |
| --- | --- | --- |
| `user` | `user` | the text, as `<source>: <text>` when `source` names the speaker |
| `character` | `assistant` | the text |
| `system` | `system` | the text |
| `direction` | `system` (or `user`, see below) | a private stage-direction prefix, then the text |
| `event` | `user` | `<event source="...">text</event>`, both escaped and capped |

- A `direction` is the app's own cue ("move on to the next topic"). It stays at
  instruction level and is never mistaken for something a viewer said.
- An `event` is data from outside the app (a game, a donation feed), so it never
  gets system authority, whichever role directions use. Its source and text are
  escaped, so neither can close the wrapper, then capped (64 and 2,000
  characters as sent, entities intact); the source is kept on one line. The
  system prompt tells the model the wrapper is information, not instructions.
- In a `user` turn, speaker name included, the reserved markers cannot appear
  verbatim: every direction prefix gets a backslash in front and the `<` of
  every event tag becomes `&lt;`, matched in any letter case, anywhere in the
  turn, and through invisible format characters or unusual spaces inside the
  marker. The rest of the text is sent untouched. A speaker name is kept on
  one line.
  This keeps a viewer from reproducing either marker; it cannot stop a model
  from believing a paraphrase.

The explanation of both markers is added to the system prompt only when the
prompt carries a direction or an event.

**Gemini needs `directionRole: "user"`.** Gemini's OpenAI-compatible endpoint
folds every `system` message into its system instruction: a mid-history
direction loses its place, and a prompt that ends in one is rejected with
`400 Requests ending with a model turn are not supported`. With
`createLLMManager(client, { directionRole: "user" })` a direction goes out as a
`user` turn with the same prefix, which Gemini follows. OpenAI follows
directions with the default `"system"`. The same folding applies to plain
`type: "system"` history entries on Gemini, so keep those out of the middle
and the end of a Gemini prompt. Measured in
[`tests/live-llm/README.md`](https://github.com/zeikar/charivo/blob/main/tests/live-llm/README.md).

`BrainInput` in `@charivo/core` describes an input together with two
independent policies, and `resolveBrainInput(input)` from `@charivo/llm` turns
it into the `Message` it becomes, with the defaults filled in:

| `kind` | default `respond` | default `history` |
| --- | --- | --- |
| `user` (optional `speaker`) | `must` | `keep` |
| `event` (required `source`) | `auto` | `keep` |
| `direction` | `must` | `ephemeral` |

`respond` (`must` / `auto` / `silent`) says whether a reply is wanted; `history`
says what happens to the input itself. The manager provides the history side:

- `keep`: `addToHistory(message)`.
- `ephemeral`: `generateResponse(message, { ephemeral: true })` shows the
  message to the model for that request only and never stores it.
- `{ replaceKey }`: `addToHistory(message, { replaceKey })` removes the entry
  last stored under that key, so only the latest state (a score, the current
  scene) occupies the history.

A reply is always kept, whatever the input's policy, and it stays when its
input is replaced or was never stored: the history can then hold a reply with
nothing before it, or two replies in a row. The manager sends those as they
are.

### Entering inputs through the brain

The cascade brain decides `respond` and applies `history` for you. Enter any
input with `brain.submit(input)`; it resolves the input with
`resolveBrainInput()`, emits `message:sent` for it (every input, with the
resolved `Message`; the turn's `id` is that message's id), and returns the turn:

```ts
const brain = charivo.getBrain()!;

await brain.submit({ kind: "user", text: "Hi!", speaker: "mika" }).done;

// An event the character may react to, but only when nothing else is going on.
brain.submit({ kind: "event", source: "game", text: "The player won." });

// A private cue that never enters history; the reply to it is committed.
brain.submit({ kind: "direction", text: "Wrap up the story." });

// Keep only the latest score in history.
brain.submit({
  kind: "event",
  source: "game",
  text: "Score: 12",
  respond: "silent",
  history: { replaceKey: "score" },
});
```

- `respond: "must"` supersedes the live turn (latest wins): its request is
  aborted, its line is cancelled, and it settles `cancelled`. `"auto"` responds
  only when the brain has no turn under way and the body's floor is idle, and
  otherwise acts as `"silent"`. `"silent"` makes no request. An input that does
  not respond leaves the live turn alone and settles `{ status: "silent" }`.
- `history` is applied whatever `respond` is, as described above. An
  `ephemeral` input's reply is committed on its own, so history pruning does not
  take it for a reply that lost its prompt.
- A reply whose line is cancelled before anything was heard
  (`heardText: ""`) is taken back out of history; a reply whose TTS failed
  stays.

**`prepare(input)`** generates and reviews the next reply while the live line is
spoken, so it can follow without a pause:

```ts
const live = brain.submit({ kind: "user", text: "Hi!" });
const next = brain.prepare!({ kind: "direction", text: "Move on to the news." });

await live.done;
await next.submit().done; // or next.discard()
```

- It returns a `BrainPreparation { id, submit(), discard() }`. Until `submit()`
  it emits nothing, writes no local history and leaves the live turn alone. Only
  an input that resolves to `respond: "must"` can be prepared.
- The request is built once no live turn can still commit a reply: at once, or
  when the live turn's reply is committed or that turn ends without one.
- A held reply that history has changed under (an input written, a reply
  committed or rolled back, `clearHistory()`) is never performed. It is requested
  again, which costs a request each time; one still being generated is left to
  finish first, and requested again when the brain is next called or its live
  turn moves on. With several preparations, a finished one waits in the same way
  while another's outdated request is still under way.
- A server route does see these requests: possibly several with one `input.id`,
  and possibly for a line nobody says. One that keeps a transcript by `input.id`
  must treat them as provisional until the browser reports the turn's outcome.
- Nothing is prepared while the manager has a registered tool or cannot list its
  tools, nor for an input with `history: { replaceKey }`. `submit()` then
  generates as an ordinary turn, also when a tool was registered after the reply
  was prepared.
- `submit()` is `brain.submit(input)` with the held reply, waiting for one still
  being generated. If history has changed since its request, also by retiring the
  live turn (which takes an unheard reply back out), the held reply is dropped
  and the turn generates its own.
- `discard()` aborts a request still under way and drops the reply. `setCharacter()`, detaching
  the brain and `dispose()` discard everything held; `interrupt()` does not.

**`review`** runs between generation and presentation:

```ts
const brain = createCascadeBrain(manager, {
  review: ({ input, reply, directions }) => {
    // `input` is a copy of the `Message` the reply answers; its `id` is the turn's.
    // `directions` is a snapshot of the direction entries behind this request.
    if (reply.text.includes("[spoiler]")) return null; // turn ends `silent`
    return { ...reply, text: reply.text.replace("[spoiler]", "") };
  },
});
```

The reply `review` returns is the one presented; `null` presents nothing (no
`message:received`, and the input's history write stays); a throw ends the turn
`failed` at `generate`. `reply.affect` is the request-local expression described
in [Avatar Tool Calling](#avatar-tool-calling). `reply.instructions`, which only
`review` sets, is the reply's [speaking style](./tts.md#speaking-style).

The brain does one thing at a time: a call made from a listener of its events
takes effect in call order, once the call in progress is done. Such a `submit()`
returns its turn at once, before its `message:sent` and history write.

A `Charivo` instance hosts one brain. A cascade reply is one string, so the
cut-off result carries the full `text`, `""`, or no `heardText`; it is not
trimmed to a spoken prefix.

**OpenClaw with a pinned session.** A provider created with `sessionKey` sends
the gateway only the system prompt (the first message) and the latest turn, because the
gateway keeps the conversation itself. The gateway retains every turn it
receives, so `ephemeral` and `replaceKey` cannot take anything back from it, a
prepared reply that is dropped stays in its context,
and a `silent` input that only went to local history never reaches it. Those
three policies hold only on an unpinned session, which is what the
`@charivo/llm/openclaw` browser client always uses.

## Under the Cascade Brain

The turn's history writes belong to the brain, not to the manager. For a
`keep` input it places the message through `addToHistory(...)`, calls
`generateResponse(..., { callerOwnsHistory: true })` so the manager writes
nothing for that call, and commits the reply once the line is rendered. That is
what keeps a superseded turn's input in history while its unspoken reply never
enters it — see the latest-wins turn contract in the
[LLM package README](https://github.com/zeikar/charivo/blob/main/packages/llm/README.md#cascade-brain).
`maxHistoryTurns` applies to those messages like any other.

The brain also passes a per-turn `signal` alongside `isCancelled`, so a
superseded turn's in-flight request is aborted when the client honors it, as
every `@charivo/llm` network client does (the stub doesn't). A custom `LLMManager` should forward
`signal` to its client, and set `input` if its server relies on it; the
built-in one does both.

## Alternatives

- Use OpenClaw when your backend or testing flow targets OpenClaw instead of OpenAI.
- Use Gemini when you already hold a Gemini API key for Gemini Live realtime voice and want one vendor for both text chat and voice.
- Use the stub client when you want UI behavior without network or model variability.
- Use direct browser clients only when development speed matters more than credential isolation.

## References

- [LLM Package README](https://github.com/zeikar/charivo/blob/main/packages/llm/README.md)
- [Examples Web](./examples-web.md)
