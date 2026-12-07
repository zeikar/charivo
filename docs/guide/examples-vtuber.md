---
title: Examples VTuber
sidebar_position: 13
---

# Examples VTuber

`examples/vtuber` is the third reference app. It is the answer to a question the
other two leave open: Charivo does not decide when the character speaks, so how
does an app that feeds it from several sources do that? See
[Architecture — What Charivo Does Not Do](./architecture.md#what-charivo-does-not-do).

It runs a scripted ten-minute livestream on its own. Haru, an Iki character,
opens the show, moves through topics, answers a mock viewer chat, reacts to
game events, fills quiet moments, and says goodbye. The game events are
scripted by default; an optional game, a separate loopback process that plays
real Minesweeper boards or High-Low decks, can supply them live. A Director
panel picks the game and shows each decision as it is made.

It is local-only: it has no live demo, and its scripts bind to `127.0.0.1`.

## What It Demonstrates

- A Director that decides what the character says next from four inputs: viewer
  chat, external agent events, an idle timer, and a segment schedule
- A priority queue with pacing, cooldowns, and interrupts in front of a
  [conversation brain](./llm.md), which is latest-wins on its own: every line
  is one typed `brain.submit(...)` turn
- A portable Director module that reaches the character only through two small
  contracts (`CharacterPort` and `ShowEventSource`), so the same module could sit
  in front of a different adapter
- A talker and an avatar classifier kept apart: the LLM writes only the spoken
  line, and the brain's `review` asks `@charivo/avatar`'s
  [LLM classifier](./avatar.md#text-driven-director) for its expression and motion
  with a second call before the line is spoken, then picks the
  [speaking style](./tts.md#speaking-style) that goes with that face. A failed or
  slow classification does not stop the line, and a line about a game event
  skips it for the game's own affect hint. Her persona asks for about one short
  sentence, and the speech review cuts a reply to 160 characters before it is
  classified and spoken
- A broadcast view for OBS to capture (press B): the game, chat, subtitle and
  character on one 16:9 picture without controls, over the same running show
- Gaze by rule: `charivo.react({ gaze })` turns her to the chat she is reading,
  the game, the cell or card she is about to play, or the viewers
- A game process that hosts two games, one per task, while Haru narrates the
  play: Minesweeper, whose Player Brain is a solver that reasons only as far as
  the play style's skill, plus a model only on forced guesses; and High-Low,
  whose rule player calls on exact odds, with a model only on close calls and
  big pots. It feeds the show over a WebSocket (a reflex on the face, then a
  paced line, silent state context, and a view frame for the UI), hears back on
  the same socket when each line about it starts and ends. Minesweeper waits
  for her at decisive moments (a guess's click, a big cascade, the next task);
  High-Low waits for each line she speaks about it, talks about a routine card
  only every few cards (the style's `talkEvery`), turns no card while any
  line is being spoken or waits in the Director's queue, and plays short rounds
  of 10 calls from its 52-card shuffle, back to back through its segment. It
  takes tasks over a hand-written, A2A-shaped JSON-RPC control plane, and the
  operator picks the game in the Director panel
- Typed inputs for the three kinds of cue (`user` for viewer chat, `direction`
  for stage directions, `event` for game events) instead of text tags, and a
  `review` hook on the brain that withholds a reply echoing a stage direction,
  with a record of how the earlier tag-based workaround held

## How The Pieces Connect

```text
Director (queue, pacing) -> CharacterPort -> brain.submit(typed input)
  -> cascade brain (LLM, `review`) -> body.perform() -> TTS and render
```

The Director never talks to Charivo. The cascade adapter passes each line's
typed input to the brain and maps the settled `BrainTurnResult` onto the port:
`completed` and `cancelled` carry over, `failed` and `silent` both fail the
line. The brain's `review` receives the reply together with the request's
stage directions, and a reply that repeats one verbatim throws, so the line
fails and nothing is spoken. Any other reply is classified there, and goes out
with its face, motion and speaking style. See [LLM](./llm.md) for the brain and
[Architecture](./architecture.md) for the body.

With the game on, game messages enter through a source:

```text
game process --notify--> game source --> reflex on the face (body.react)
                                     \--> agent event --> Director --> line
game process --context-> game source --> silent history (replace by key)
game process --view----> board or High-Low view in the UI (not the source, not the log)
Director log --line start / end--> line reports --line / show--> game process
operator (panel, the picked game) or the show's segment for that game
  --SendMessage / GetTask / CancelTask--> game process
```

A `notify` shows its reflex even when the Director ignores the event, and a
`context` never becomes a line. The line reports follow each notify through the
Director's own log, and each wait they end is also bounded by a timeout. The
control plane is A2A-shaped, not
conformant: no streaming, and no SDK. See
[Game Brain](https://github.com/zeikar/charivo/blob/main/examples/vtuber/README.md#game-brain)
in the README for the protocol, the deadline rule and the reasons.

## Package List

```text
@charivo/core
@charivo/llm (remote client) + @charivo/tts (remote and Web Speech players)
@charivo/avatar
@charivo/render + @charivo/render-iki
@charivo/server (the chat route)
```

Chat goes through Gemini or OpenAI on the server, chosen by
`VTUBER_LLM_PROVIDER`. Speech is a local TTS server when one is running, and
otherwise the browser's Web Speech API, with lip sync simulated from the text.
The game process uses OpenAI directly, only for Minesweeper's forced guesses and
High-Low's close calls and big pots, and runs rule-only without a key.

## API Routes

There are two server routes:

- `POST /api/chat`
  Uses `@charivo/server/gemini` (model `gemini-3.5-flash-lite`) by default, or
  `@charivo/server/openai` (model `gpt-5.6-terra`) when `VTUBER_LLM_PROVIDER` is
  `openai`. The model is pinned by the route, and the request's message count, size, and tool schemas
  are capped. It has no authentication and no rate limiting. It serves two
  callers, the talker and the avatar classifier, and neither sends tools
- `POST /api/tts`
  Streams PCM from an optional local
  [mlx-audio](https://github.com/Blaizzy/mlx-audio) server on `127.0.0.1:8000`
  (`pnpm --filter ./examples/vtuber tts`; Apple Silicon, needs uv, downloads 3.1
  GB once). The model (Qwen3-TTS 1.7B) and the voice are pinned by the route

The game is not a route. It is a separate Node process on
`127.0.0.1:3003` (`pnpm --filter ./examples/vtuber game`) that the browser
reaches directly, and it accepts only the app's own origin or a request with no
`Origin` (any local process). It is the one place
that reads `OPENAI_API_KEY` outside the chat route, and it caps its model calls
at 8 per task and 60 per process, shared by both games.

Because the routes are unauthenticated and the show makes requests without anyone
typing, the `dev` and `start` scripts both pass `--hostname 127.0.0.1`. Do not expose the app on a
network or deploy it as it is.

## Why Speech Is Local

A ten-minute show needs dozens of lines, and Gemini TTS was capped at 10 requests
per day on the demo key (measured 2026-11-22). A local model has no quota,
its voice is the same on every browser, and its real audio drives lip sync. The
browser's voice remains the fallback. See
[Pacing and quotas](https://github.com/zeikar/charivo/blob/main/examples/vtuber/README.md#pacing-and-quotas)
in the README.

## Files To Read

- [`examples/vtuber/README.md`](https://github.com/zeikar/charivo/blob/main/examples/vtuber/README.md)
  for the run steps, the quota notes, the architecture, and the findings
- [`examples/vtuber/src/director/`](https://github.com/zeikar/charivo/tree/main/examples/vtuber/src/director)
  for the portable Director, its policy, and its tests
- [`examples/vtuber/src/adapters/charivo-cascade-port.ts`](https://github.com/zeikar/charivo/blob/main/examples/vtuber/src/adapters/charivo-cascade-port.ts)
  for how a settled brain turn becomes the end of a line
- [`examples/vtuber/src/game/`](https://github.com/zeikar/charivo/tree/main/examples/vtuber/src/game)
  for the game: the task host and its game modules, the Minesweeper rules and
  solver, the High-Low deck, the players of both games, their match runners,
  the outbox timing, the protocol, and the A2A-shaped control plane
- [`examples/vtuber/src/adapters/charivo-game-source.ts`](https://github.com/zeikar/charivo/blob/main/examples/vtuber/src/adapters/charivo-game-source.ts)
  for how a game message becomes a reflex, a line, or silent context
- [`examples/vtuber/src/app/hooks/useVtuberShow.ts`](https://github.com/zeikar/charivo/blob/main/examples/vtuber/src/app/hooks/useVtuberShow.ts)
  for the wiring

Two sections of the README matter beyond this app:

- [Architecture](https://github.com/zeikar/charivo/blob/main/examples/vtuber/README.md#architecture)
  maps the Director, through the brain, onto a talker plus skill agents, and
  says what is not built and what the game agent builds
- [Findings: non-user input](https://github.com/zeikar/charivo/blob/main/examples/vtuber/README.md#findings-non-user-input)
  records what feeding a character stage directions cost before typed inputs,
  and which API now answers each of the three findings: typed inputs, the
  brain's `review`, and `performance:*` / `floor:changed`

## Run It

From the repository root, with `GEMINI_API_KEY` set in
`examples/vtuber/.env.local` (or `OPENAI_API_KEY` and
`VTUBER_LLM_PROVIDER=openai`):

```bash
pnpm install
pnpm build
pnpm --filter ./examples/vtuber dev
```

Then open `http://127.0.0.1:3002` and press Start. The show spends the key
unattended until its ending segment, at least ten minutes in.

For the local voice (Apple Silicon, needs uv), start this before opening the
page. The first use downloads 3.1 GB; let it finish, then reload:

```bash
pnpm --filter ./examples/vtuber tts
```

To use the game, run it in another terminal. It reads `.env.local` too: with
`OPENAI_API_KEY` it spends that key on Minesweeper's forced guesses and
High-Low's decisive calls, and without it, it plays rule-only. A key already
exported in your shell wins over the file:

```bash
pnpm --filter ./examples/vtuber game
```

Then turn on Live game in the Director panel, pick Minesweeper or High-Low, and
press Start board or Start deck there. With it on, the show plans its game segment
around the pick, or around the game already in play when it starts, and that
segment also starts the game's tasks by itself; High-Low starts its first deck
as the segment begins and each next one 17 s after the last ends, while 190 s of
the segment is left. While a running show is in its game segment the panel's
Start deck is off (Cancel stays on; Start board stays on), since a manual deck
would bypass that fit. The
pick is locked while a task
the page started is live, while a show is starting, and while a show runs on a
game's plan. Node 22.13 or newer is required; the script uses
`--experimental-strip-types`.

## When To Use It

Use `examples/vtuber` when you want:

- a reference for putting a scheduler and priority queue in front of the character
- a worked example of an interrupt that stops idle talk for an urgent viewer, or
  an agent's own older news for its urgent news
- an adapter pattern that keeps the scheduling logic independent of Charivo

Use [Examples Web](./examples-web.md) instead for the LLM/TTS/STT client styles,
or [Examples Companion](./examples-companion.md) for a realtime-only app.

## Related Guides

- [Architecture](./architecture.md)
- [LLM](./llm.md)
- [Avatar Control](./avatar.md)
- [Examples Web](./examples-web.md)
- [Examples Companion](./examples-companion.md)
