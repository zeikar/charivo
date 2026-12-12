# Charivo VTuber

A compact showcase of an autonomous AI VTuber built on Charivo's public API.
It runs a scripted ten-minute show on its own: Haru, an
[Iki](https://github.com/zeikar/iki) character, opens the stream, talks through
topics, answers a mock viewer chat, reacts to scripted game events, fills quiet
moments, and says goodbye. A Director panel next to the stage shows every
decision the show makes.

> **The full app moved to [ikiru](https://github.com/zeikar/ikiru)**, with its
> history: real games (Minesweeper, High-Low) played by a game process, the
> broadcast view for OBS, and the ongoing work. This example keeps only what
> shows how Charivo is used.

The point is the part Charivo deliberately does not do: **deciding when to
speak**. Charivo gives the character a voice, a face and a conversation, and
[leaves scheduling to the app](../../docs/guide/architecture.md#what-charivo-does-not-do).
This example is one way to build that layer.

It is local-only: there is no live demo, and the scripts bind to `127.0.0.1`.

## What it demonstrates

- A Director (`src/director/`) that decides what the character says next from
  four inputs: viewer chat, external agent events, an idle timer, and a segment
  schedule. It has a priority queue with pacing, cooldowns and interrupts, and
  reaches the character only through two small contracts (`CharacterPort` and
  `ShowEventSource`). It has no dependencies, and a test enforces that.
- The brain/body split: the Director never talks to Charivo. The cascade
  adapter (`src/adapters/charivo-cascade-port.ts`) turns each line into one
  typed `brain.submit(...)` turn (`user` for viewer chat, `direction` for stage
  directions, `event` for game events) and maps the settled `BrainTurnResult`
  back onto the port. The brain's `review` hook withholds a reply that repeats
  a cue.
- Scripted inputs: a mock viewer chat (a text box plus scripted viewers,
  including a super chat) and scripted game events (`fake-game-events.ts`),
  both toggled in the Director panel. A real game would feed the same
  `ShowEventSource`.
- Avatar reactions: `@charivo/avatar`'s
  [LLM classifier](../../packages/avatar/README.md#text-driven-director) picks
  the expression and motion for each line before it is spoken, and with them
  the voice style. Haru's gaze follows the chat she reads.
- A cascade stack (chat through a server route on Gemini or OpenAI, a local or
  browser voice) driving an Iki character through `@charivo/render-iki`.

```text
Director (queue, pacing) -> CharacterPort -> brain.submit(typed input)
  -> cascade brain (LLM, `review`) -> body.perform() -> TTS and render
```

Out of scope: real viewer chat, realtime voice, authentication, rate limiting,
deployment, persistence (each Start begins an empty conversation), and any
change to a `@charivo/*` package.

## Run it

You need one key, and you pick the provider for the chat route. Create
`examples/vtuber/.env.local` with one of:

```bash
# Gemini (the default)
GEMINI_API_KEY=your_gemini_api_key_here

# or OpenAI
OPENAI_API_KEY=your_openai_api_key_here
VTUBER_LLM_PROVIDER=openai
```

Then, from the repository root:

```bash
pnpm install
pnpm build
pnpm --filter ./examples/vtuber dev
```

Open `http://127.0.0.1:3002`, wait for the stage to load, and press **Start**.
The Start click is also the user gesture the browser needs before it allows
speech. Without a local voice the page speaks through the browser's Web Speech
API.

**The show spends the key unattended.** Once started it keeps making chat
requests, with nobody typing, until the ending segment finishes (at least ten
minutes) or you press **Stop**.

**The routes are unauthenticated.** `POST /api/chat` forwards to the provider
with your key and checks only the shape of the request. That is why `dev` and
`start` pass `--hostname 127.0.0.1`: `next dev` and `next start` listen on every
interface by default, which would let anyone on your network spend the key. Do
not remove the flag or deploy this app as it is.

**Optional: a local voice (Apple Silicon).** In another terminal, from the
repository root:

```bash
pnpm --filter ./examples/vtuber tts
```

This needs [uv](https://docs.astral.sh/uv/). It runs
[mlx-audio](https://github.com/Blaizzy/mlx-audio) on `127.0.0.1:8000` with
Qwen3-TTS 1.7B (Apache-2.0), reached through `POST /api/tts`, which uses
`@charivo/server/mlx-audio` and the browser-side `@charivo/tts/remote` player.
Start it before the page: as the page loads it has the server speak a short
line, and uses Web Speech for that page load if none comes back within 25 s.
The very first use downloads 3.1 GB, so let that finish and reload. The
server is unauthenticated too: stop it when you are done.

## Pacing and quotas

The pacing lives in `src/app/lib/show-plan.ts`: `idleAfterMs` 8 s,
`minLineIntervalMs` 9 s, `failedLineBackoffMs` 14 s. These space the lines;
they are not request limits. A line makes two requests to `/api/chat` (the
talker, then the avatar classifier), which count against the same key. The
route pins the model per provider and caps the shape of a request, not its
rate (`src/app/api/demo-limits.ts`). A failed line is logged, counted and
skipped, not retried.

## Findings that still apply

- **Typed inputs beat text tags.** Cues and events once had to be stored as
  `user` turns, which used up `maxHistoryTurns` and left an interrupted cue in
  history. Typed inputs fixed it: a `direction` is ephemeral, and an unheard
  reply is taken back out of history. The brain's `review` sees the reply and
  the request's directions before anything is presented, and `performance:*`
  and `floor:changed` expose a line's life.
- **A paraphrased cue is still spoken.** `review` catches a verbatim echo, not
  a paraphrase. The Director panel's leak counter mostly catches the word
  "director".
- **An event reads as information, not as the character's own action.**
  `@charivo/llm` frames every event as something to react to, so a reaction to
  Haru's own move came out as a commentator's verdict. The persona carries the
  rule that such an event is her move, in the first person.
- **Classify before speaking.** The line waits for its face and voice style.
  Measured 2026-11-23 on `gemini-3.5-flash-lite`: median 1.1 to 1.3 s from the
  talker request to the start of speech, at most 12 `/api/chat` requests in any
  60 s window, an expression on every line, and a motion that fit about 10 of
  16 lines. Telling the classifier that most lines need no motion cut the
  over-eager motions. Those runs predate the move to Iki.
- **Local speech has no quota.** Gemini TTS was capped at 10 requests per day on
  the demo key (measured 2026-11-22), too few for a ten-minute show. Qwen3-TTS
  on an M4 produced the first audio about 0.55 s after the request, with the
  model loaded.
- **A no-input run works.** With both scripted sources off, the show reached
  its ending 631 s after Start with no overlapping lines (measured 2026-11-22
  on an earlier build).

The tests cover sequencing and input typing against scripted replies. They do
not show how a real model handles cues, or anything about browser audio; those
need a live run.

## Credits

Haru wears Twin, the twin-tails model drawn and rigged with
[Iki](https://github.com/zeikar/iki) (MIT). `public/iki/hero.iki` is a link to
`examples/web`'s copy, so refreshing Iki there updates both apps. Its
expressions and motions carry their own descriptions, which the avatar
classifier reads from the file; `HARU_AFFECT_MAP` and the voice styles name its
expression ids and motion groups, and a test fails if the file stops having
one of them.
