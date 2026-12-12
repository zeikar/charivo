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
scripted game events, fills quiet moments, and says goodbye. A Director panel
shows each decision as it is made.

It is local-only: it has no live demo, and its scripts bind to `127.0.0.1`.

The full app, with real games (Minesweeper, High-Low), a broadcast view for OBS
and the ongoing work, lives in its own repository,
[ikiru](https://github.com/zeikar/ikiru). This example is the compact showcase
that stays with Charivo.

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
  slow classification does not stop the line. Her persona asks for about one short
  sentence, and the speech review cuts a reply to 160 characters before it is
  classified and spoken
- Scripted viewers and game events, both toggled in the Director panel, as the
  inputs a real chat or game would supply
- Gaze by rule: `charivo.react({ gaze })` turns her to the chat she is reading,
  or to the viewers
- Typed inputs for the three kinds of cue (`user` for viewer chat, `direction`
  for stage directions, `event` for game events) instead of text tags, and a
  `review` hook on the brain that withholds a reply echoing a stage direction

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
  for the run steps, the quota notes, and the findings
- [`examples/vtuber/src/director/`](https://github.com/zeikar/charivo/tree/main/examples/vtuber/src/director)
  for the portable Director, its policy, and its tests
- [`examples/vtuber/src/adapters/charivo-cascade-port.ts`](https://github.com/zeikar/charivo/blob/main/examples/vtuber/src/adapters/charivo-cascade-port.ts)
  for how a settled brain turn becomes the end of a line
- [`examples/vtuber/src/app/hooks/useVtuberShow.ts`](https://github.com/zeikar/charivo/blob/main/examples/vtuber/src/app/hooks/useVtuberShow.ts)
  for the wiring
- [Findings that still apply](https://github.com/zeikar/charivo/blob/main/examples/vtuber/README.md#findings-that-still-apply)
  records what feeding a character stage directions cost before typed inputs,
  and which API now answers it: typed inputs, the brain's `review`, and
  `performance:*` / `floor:changed`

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
