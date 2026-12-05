# Charivo VTuber

An autonomous AI VTuber built on Charivo's public API. It runs a scripted
ten-minute show on its own: Haru, an [Iki](https://github.com/zeikar/iki)
character, opens the stream, talks
through topics, answers a mock viewer chat, reacts to game events (scripted, or
from an optional Minesweeper game process that plays real boards), fills quiet
moments, and says goodbye. A Director panel next to the stage shows every
decision the show makes.

![The broadcast view mid-show: Haru's Minesweeper board on the left, the mock chat with a highlighted super chat at the top right, Haru at the bottom right, and her spoken line as a subtitle](./docs/broadcast-game.webp)

Captured from a real five-minute show on 2026-12-04 (Gemini chat, the local
voice, the game process playing its own boards). The viewers are the scripted
mock chat. Below, just after a win, as the next board opens:

![The broadcast view as a new board starts: Haru laughing with her eyes closed while her subtitle says she cleared the last board](./docs/broadcast-win.webp)

The point is the part Charivo deliberately does not do: **deciding when to
speak**. Charivo gives the character a voice, a face and a conversation, and
[leaves scheduling to the app](../../docs/guide/architecture.md#what-charivo-does-not-do).
This example is one way to build that layer, and it records what the missing
core primitives cost, and how the brain/body split answered each (see
[Findings](#findings-non-user-input)).

It is local-only: there is no live demo, and the scripts bind to
`127.0.0.1`.

## What it is and is not

It is a worked example of:

- a Director that decides what the character says next from four inputs (viewer
  chat, external agent events, an idle timer, and a segment schedule)
- an optional game, a separate loopback process that plays real Minesweeper
  boards with a Player Brain, feeds the show events about the play and takes
  board tasks over an A2A-shaped control plane (see
  [Game Brain](#game-brain))
- a priority queue with pacing, cooldowns, and interrupts in front of a
  conversation brain: every line is one typed `brain.submit(...)` turn
- a cascade stack (chat through a server route on Gemini or OpenAI, a local or browser voice) driving an
  Iki character through `@charivo/render-iki`, with `@charivo/avatar`'s
  [LLM classifier](../../packages/avatar/README.md#text-driven-director)
  choosing its expression and motion, and with them its voice style, from the
  line before it is spoken

It is a minimum viable demo, not a product. Out of scope:

- real viewer chat (the chat is a mock: a text box plus scripted viewers)
- the official A2A SDK, or commands the talker issues through LLM tools (the
  operator, or the show's own segment, starts the game's tasks, never the
  talker)
- realtime voice (the cascade adapter is the only adapter)
- authentication, rate limiting, or deployment
- persistence: each Start begins an empty conversation
- changes to any `@charivo/*` package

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
speech.

**Broadcast view.** Press **B** (or the button) for the picture viewers see:
Haru in her room, the chat, her line as a subtitle, and the board while there is
one, with no controls. **B** or **Esc** comes back. The picture is the largest
16:9 box that fits the window, with black around it. The show runs in this tab,
so capture this window in OBS, with the browser full screen or its toolbar
cropped; the page opened as a browser source would run a second show. Errors and
the Director show only in the operator view.

![The operator view in the same show: the stage with Haru's speech bubble, the live board, the stream chat with queued and super chat badges, and the Director panel's decision log](./docs/operator.webp)

**The routes are unauthenticated.** `POST /api/chat` forwards to the
provider with your key and checks only the shape of the request. That is why
`dev` and `start` pass `--hostname 127.0.0.1`: `next dev` and `next start`
listen on every interface by default, which would let anyone on your network
spend the key. `POST /api/tts` reaches only the local TTS server below. Do not
remove the flag or deploy this app as it is.

**Optional: a local voice (Apple Silicon).** In another terminal, from the
repository root:

```bash
pnpm --filter ./examples/vtuber tts
```

This needs [uv](https://docs.astral.sh/uv/). It runs
[mlx-audio](https://github.com/Blaizzy/mlx-audio) on `127.0.0.1:8000` with
Qwen3-TTS 1.7B (Apache-2.0). Start it before the page: as the page loads it has
the server speak a short line, and uses Web Speech for that page load if none
comes back within 25 s. Loading the model first took 5 to 13 s, and Start waits
for it. The very first use downloads 3.1 GB, so let that finish and reload.

The TTS server is unauthenticated too. It binds to loopback, but a page in your
browser can still make it load another model while it runs (`POST /v1/models`
takes a query parameter, and `--allowed-origins` only limits reading the
answer), so stop it when you are done.

**Optional: the game.** In another terminal, from the repository root:

```bash
pnpm --filter ./examples/vtuber game
```

It listens on `127.0.0.1:3003` and reads `examples/vtuber/.env.local` through
`--env-file-if-exists` (a missing file is fine). With `OPENAI_API_KEY` set, the
game spends that key on forced guesses; without it, it plays rule-only and
makes no paid call. A key already exported in your shell wins over the file, so
unset it if you want the file's key. Then turn on **Live game** in the Director
panel (off by default), pick a difficulty (intermediate by default), and use
**Start board** and **Cancel** there. With it off or the game not running, the
show behaves as before; with it on and connected, Start picks a show plan whose
long Minesweeper segment starts boards by itself (see [Game Brain](#game-brain)).
The script is `node --env-file-if-exists=.env.local --experimental-strip-types
src/game/main.ts`, checked on Node 26.8.1. On Node 22.13 to 22.17, the repo's
minimum, the Node docs say that flag is what enables it; that was not run here.

**The show spends the key unattended.** Once started it keeps making chat
requests, with nobody typing, until the ending segment finishes (at least ten
minutes) or you press **Stop**. A connected game adds its own spend, up to the
caps under [Safety](#game-brain).

## Game Brain

A separate Node process (`src/game/`) plays real Minesweeper, one board per
task, on `127.0.0.1:3003`. It talks to the show over two planes on one port.
"Brain" names three things here: `src/game/brain.ts` is the A2A task lifecycle,
`PlayerBrain` is the move chooser, and the Character Brain is Charivo's cascade
brain that speaks.

**Two brains.** The **Player Brain** (in the game process) chooses moves: a
solver opens every cell it can prove at the play style's skill, and a language
model is asked only to pick among near-tied forced guesses. The **Character Brain** (Haru, in the browser)
narrates the play as her own, from second-person game events such as "You opened
D4". She never decides a move and the talker issues no commands. The two are
coupled at a few decisive moments: the show tells the game when the line about
a game event has started and when it is over, and the Player Brain waits for
that before a guess's click, after a big cascade and before the next board (see
**Floor-gated play** below).

**Modules under `src/game/`:**

| File                    | Role                                                                                                                                                  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `minesweeper/board.ts`  | The rules: seeded board, first-click safety, cascade, flags, win and loss. Beginner is 9x9 with 10 mines, intermediate 16x16 with 40. Imports nothing |
| `minesweeper/solver.ts` | Analysis of the public view, as deep as the skill allows: proven safe cells, proven mines, and the mine chance of every other hidden cell             |
| `player.ts`             | The `PlayerBrain` interface, `certainMove`, the rule player and the hybrid player                                                                     |
| `llm-player.ts`         | The one file that holds the network call and the key                                                                                                  |
| `play-style.ts`         | How the persona plays; the show sends it with each board. Imports nothing                                                                             |
| `match.ts`              | Plays one board: observe, analyze once per revision, ask the player, check, apply, publish                                                            |
| `salience.ts`           | A pure ranking of what a move is worth saying, the second-person texts, and which lines the game waits for (`gate`)                                   |
| `outbox.ts`             | Every frame the game sends and all of its timing, including the waits for Haru's lines, followed through the show's reports                           |
| `brain.ts`              | The A2A task lifecycle: one board per task                                                                                                            |
| `server.ts`, `main.ts`  | The HTTP and WebSocket listener; `main.ts` reads the key and builds the player                                                                        |
| `protocol.ts`, `a2a.ts` | The wire shapes, the show's frames back to the game included; both import nothing the browser cannot load                                             |

**The players.** `PlayerBrain<V, A>` has one method, `decide(observation,
{ signal, deadlineAt })`, and answers `{ action, reason, by }` where `by` is
`rule`, `llm` or `fallback`. Kind (opening, certain, guess) and risk are derived
by the match from the solver, never reported by the player. Three players ship:

- the rule player takes the certain move when there is one, else the
  lowest-risk guess
- the LLM player (`gpt-5.6-terra`, 6 s timeout, 150 completion tokens) picks one
  of at most four near-tied candidates and gives a short reason
- the hybrid player asks the LLM only when `shouldUseLlm` says the turn is a real
  choice (`defaultShouldUseLlm`: no certain move, and two or more candidates
  within the play style's risk margin), else the rule player

A certain move has one definition, `certainMove`: a proven safe reveal, or a
proven unflagged mine when the play style flags mines. The match replaces any
other decision made while one exists with the rule pick, and replaces an illegal
or failed LLM answer with it too.

**The solver and the skill** (`minesweeper/solver.ts`). The play style's `skill`
sets how far one analysis reasons, and the player sees nothing past it:

| Skill    | Deduction                                                  | Mine chances |
| -------- | ---------------------------------------------------------- | ------------ |
| `novice` | One number at a time                                       | Estimates    |
| `casual` | Also compares two numbers, one inside the other            | Estimates    |
| `expert` | Also enumerates each connected group of unknown cells      | Exact        |

What is proven is true at every skill; a lower one proves less, so it guesses
where an expert would not, and a mine can go off. At every skill, once every mine
is proven (flags do not count), the rest are proven safe. The expert's enumeration is bounded to 35
cells per group and 200,000 search nodes per analysis; past that its chances are
estimates too. Estimates are marked `exact: false`: the LLM prompt says so, and
the game's own guess texts then quote no odds. An LLM reason never may: at every
skill the prompt forbids it, and a reason with a digit or an odds word ("coin
flip", "chance", "likely", "half" and the like) is replaced with a neutral one.
Because the board may have held a provably safe
cell the player missed, the guess texts say "You saw no safe cell", never "had".
A flag is a belief, not a proof, so flagged cells stay unknowns.

Measured on 1,000 seeded boards per row (seeds 1 to 1,000), with the rule player
and Haru's style (centre opening, flags on, 0.05 margin). In seeds 1,001 to
4,000, taken 1,000 at a time, win rate and boards with a guess differed from this
table by up to 3.5 points (beginner `novice` boards with a guess: 37.4% in seeds
1,001 to 2,000):

| Board        | Skill    | Won   | Guesses per board | Boards with a guess | Guess turns with 2+ candidates | Guesses with a provably safe cell missed |
| ------------ | -------- | ----- | ----------------- | ------------------- | ------------------------------ | ---------------------------------------- |
| beginner     | `novice` | 87.7% | 1.03              | 33.9%               | 77.8%                          | 92.0%                                    |
| beginner     | `casual` | 95.0% | 0.26              | 18.4%               | 79.0%                          | 62.3%                                    |
| beginner     | `expert` | 95.7% | 0.13              | 9.6%                | 97.0%                          | 0%                                       |
| intermediate | `novice` | 58.7% | 3.21              | 76.3%               | 85.9%                          | 94.3%                                    |
| intermediate | `casual` | 82.8% | 0.88              | 46.5%               | 88.2%                          | 59.0%                                    |
| intermediate | `expert` | 87.5% | 0.46              | 29.9%               | 96.5%                          | 0%                                       |

Haru is a `novice`: the only level that guesses on most intermediate boards, and
it still wins more than half of them. No level guesses on most beginner boards,
so the panel starts on intermediate, to show her choose. The candidates column
is the share of guess turns that reach the LLM: about 2.8 per novice
intermediate board. 6.5% of those boards have more than 8 such turns, and the
per-board cap sends the rest to the rule pick.

**The guess flow.** A forced guess is announced before its click:

1. The turn waits for the game line she is speaking, if any, to end.
2. The player starts deciding and a face-only reflex notify (`speak: false`,
   `nervous`) goes out at once.
3. When the decision resolves, the pending cell is sent in a `board` frame and
   the announcement goes out: a gated line such as "You see no safe cell and
   will take D4", with affect `nervous`. An LLM call fits inside the hold, so
   the highlight is always seen.
4. The reveal waits for the later of the guess start plus the play style's hold
   (2 to 3 s) and the decision plus 1 s, then for the announcement's line to
   end.
5. The result is one self-contained second-person `notify` that names the cell
   and the outcome, so the talker needs nothing else. A safe result is routine
   commentary (`relieved`), gated only when it opened 15 cells or more; a boom
   or a win is the board's end line, which is gated.

How long steps 1 and 4 can wait is in the table under **Floor-gated play**.

**Floor-gated play.** The floor is the right to speak, held by the line Haru is
saying; a gated line is a game line the game waits for, holding play until the
show reports that line over. Certain moves never wait,
so routine play goes on while she talks. The show reports each line's start and
end (see the data plane below).

Three kinds of line are gated, marked with `gate` by `salience.ts`: the guess
announcement, the line naming a cascade of 15 cells or more, and a board's end
line (boom or win). One line per move names a cascade: a guess's result already
does, and a certain move or an opening that also crosses the near-win threshold
gets one line saying both. All three follow one rule:

- They are `high`, so they cut idle filler. A `high` game line also cuts the
  game's own line in flight, which is why a guess first waits for the line she
  is speaking.
- Their `ttlMs` is `GATED_TTL_MS`, so one starts while the game still waits for
  it, or never.
- The outbox sends one at once, whatever the spoken gap says, and drops a held
  routine line as old news, so no wait includes gap time. A gated line still
  counts toward the spoken gap, which keeps the routine line after it clear of
  the Director's 10 s agent cooldown.

| Moment                                            | Waits on                                                                        | A silent show     | Longest                                |
| ------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------- | -------------------------------------- |
| Guess, before the reflex                          | the game line she is speaking when the turn begins, routine commentary included | 0                 | 17 s from that line's `started` report |
| Guess, before the click                           | the announcement                                                                | 12 s              | 29 s                                   |
| Cascade of 15 cells or more, before the next move | the line naming the cascade                                                     | 12 s              | 29 s                                   |
| Next board, before its opening click              | the last finished board's end line                                              | 12 s from the end | 29 s from the end                      |

The cascade pause follows the cascade's wait. The end line's wait is the only
one that outlives a board: a cancel ends the canceled board's other waits and
keeps it, so the next board's opening still waits for it.

A wait ends when the show reports `over`, or at one of two bounds in
`OutboxTiming` (values under Timing): the line start wait (`lineStartMs`) until
`started` arrives, then the line speak wait (`lineSpeakMs`), taken once, since a
second `started` does not extend it. The table's 29 s is the two added. The
start wait is what a silent show costs each decisive moment, and it sits 2 s
above the gated TTL, so a line the show can still start is always waited for.
The speak wait is above the longest line the simulation models (16.6 s). Both
are an escape hatch, not pacing: when one fires the game moves on, and she may
still be speaking. With no show (no socket, or only pages with no running show)
the game follows no line and every wait ends at once, so moves and board frames
keep the timing below.

Edge cases:

- **Skipped.** A gated line that cannot start within its TTL, because a
  viewer's answer, a cue or the 15 s interrupt cooldown holds the floor, is
  dropped as stale (or refused as `expired` when the Director can tell on
  arrival), and its wait ends then. It is never spoken after play has moved on.
- **A wait ended early**, by a cancel or by the owner's socket closing: a line
  the show already has can still start until its TTL is up.
- **Routine lines.** For the guess's first wait, the outbox also follows each
  routine line it sends on the current board, with no timer until it starts. A
  `started` report marks it as being spoken until its `over`, or for the speak
  wait. A routine line that starts after the turn begins does not hold it: it
  is older news, which the announcement overtakes like any `high` game line.
- **A hung line.** `started` is the Director's `line-start`, which comes before
  the reply, so a line whose reply or audio hangs holds the game for the whole
  speak wait from that report. A failure the Director sees (a provider error, a
  failed voice, a withheld reply) reports `over` at once.

**Timing.** The pacing sits in `outbox.ts` (`DEFAULT_OUTBOX_TIMING`) and the
TTLs in `salience.ts`, beside the Director's own pacing, so no routine line is
refused for arriving too soon (`source-cooldown`). A gated line that cannot get
the floor in time still expires, as **Floor-gated play** describes:

| Constant          | Value             | Why                                                |
| ----------------- | ----------------- | -------------------------------------------------- |
| Move cadence      | 1,200 ms          | Between certain moves                              |
| Cascade pause     | +2,000 ms         | After a cascade of 15 cells or more                |
| Guess hold        | 2,000 to 3,000 ms | The play style's hesitation                        |
| Pending highlight | at least 1,000 ms | Always seen before the reveal                      |
| Spoken gap        | 11,000 ms         | Above the Director's 10 s agent cooldown           |
| Line start wait   | up to 12,000 ms   | A gated line's wait until `started`                |
| Line speak wait   | up to 17,000 ms   | After `started`, until `over`                      |
| Reflex gap        | 4,000 ms          | Between face-only notifies                         |
| `state` gap       | 3,000 ms          | Latest state wins                                  |
| Spoken `ttlMs`    | 20,000 ms         | A late routine result is dropped, not spoken stale |
| Gated `ttlMs`     | 10,000 ms         | Below the line start wait                          |
| Next board        | 17,000 ms         | The show's wait after a board ends                 |

A board's end line is never held: it goes out with the final move, and the next
board's opening waits for it. The next-board wait (`NEXT_BOARD_DELAY_MS`, in the
app) is above the spoken gap, so the next board's own opening line is not held
behind the end line. One outbox serves the whole process, so its gaps carry
across boards, and a routine line still held when the next board starts is
dropped. A board's `durationMs` counts from its task's start, so it includes the
waits, the previous board's end line among them.

Because the spoken gap is longer than the move cadence, the game itself drops
routine lines while the gap is closed, and keeps only the best one to send when
it opens. A simulation (`src/app/lib/guess-timing.simulation.test.ts`) plays
seeded intermediate boards in Haru's style through the real game brain, game
source, line reports and Director, with the show's config, on a virtual clock.
It pins that:

- a gated line never starts after the frame it gates (the reveal, the next move,
  or the next board's first frame), and a started one is over before that frame
  lands
- no guess begins while a game line she started earlier is still being spoken,
  and a held guess goes on because she finished the line, not because it was
  cut or hit the bound
- no game line is refused or expired
- a gated line starts when the floor frees exactly at its expiry, and its start
  extends the wait; 1 ms later it is dropped as stale, and the wait ends then

It also checks that the run reaches a boom, a win, an announcement spoken to its
end before its click, a big cascade's line holding the next move, and a guess
held for a routine line. It allows 2.7 s for the reply and the first audio, then
9 to 14 s of speech, as a live show measured. It has no chat: live, a gated line
can still lose the floor to a viewer's answer, a cue or the interrupt cooldown,
and be skipped.

**Data plane, both directions.** The browser opens
`ws://127.0.0.1:3003/events` directly (loopback, not relayed: Next's App Router
cannot accept a WebSocket upgrade without a custom server, which would replace
`next dev` / `next start`). One JSON object per text frame. The game sends
three messages:

| Message   | Fields                                                                      | Limits                                                                                                                                                                                                                                                                                                                         |
| --------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `context` | `type`, `key`, `text`                                                       | `key` is `state`, the one key the game has; sent after a move and coalesced to one per 3 s                                                                                                                                                                                                                                     |
| `notify`  | `type`, `id`, `sentAt`, `urgency`, `ttlMs`, `text`, `affectHint?`, `speak?` | `id` 1 to 64 of `[A-Za-z0-9._:-]`, for correlation only; `sentAt` is the game's clock at emission (epoch ms); `urgency` is `low` / `normal` / `high`; `ttlMs` is an integer from 1,000 to 60,000; `affectHint` matches `^[a-z][a-z-]{0,23}$`; `speak`, when present, is `false` (face only, no line) and needs an `affectHint` |
| `board`   | `type`, `rev`, `cols`, `rows`, `mines`, `cells`, `status`, `pending?`       | `cols` and `rows` 1 to 30; `cells` is `cols` x `rows` characters of `.` `F` `*` `0`-`8`, with every mine `F` on a won board; `status` is `playing`, `won`, `lost` or `canceled`; `pending` is a cell label on the board such as `D4`                                                                                           |

A `board` frame is not a `GameMessage`: it is sent on every change and again to a
socket that connects mid-board, and the app routes it to the board view only,
past the feed, the adapter and the activity log. `text` in `context` and
`notify` is flattened to one line and must be 1 to 180 code points, so the
longest text, fully escaped by the event projection, fits one history slot.
Every frame is validated by the same parser before the game sends it, so a bad
text is dropped at the source and logged by field name only. A frame over 4,096
characters, invalid JSON, an unknown `type`, or a field out of range is rejected
on the show's side and shown in the panel. The game sends only to sockets
connected at that moment. A cancel after a board's first move sends the canceled board and one more
`state` saying no board is running; one before it, while the opening waits for
the last board's end line, sends nothing.

The show answers on the same socket with two frames, the only ones the game
takes from it, so the game can wait for a line it asked for:

| Message | Fields                | Limits                                                                                                                                                                                          |
| ------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `show`  | `type`, `running`     | `running` is a boolean: this page is running a show, or stopped. Sent when the page's Director starts or leaves `running`, and again on every reconnect while it runs                           |
| `line`  | `type`, `id`, `state` | `id` is the id of the notify the line was made for, in the same form; `state` is `started` or `over`. Sent only while connected: a report over a dead socket has no one to tell, and is dropped |

A show frame is at most 128 characters (`SHOW_MAX_FRAME_CHARS`). The owner
rules:

- The first socket that declared a running show is the owner.
- The game records the owner with each spoken notify it sends and takes `line`
  reports for that notify from that socket only. A notify sent with no owner is
  not followed.
- When the owner reports `running: false` or its socket closes, its waits end at
  once and its lines are forgotten. The next socket that declared a show owns
  the lines sent from then on.
- A page with no running show sends neither frame, so it neither creates nor
  ends a wait.
- A binary frame, a frame the parser rejects, or a report for an id the game is
  not following is ignored without a log line, so no page can fill the game's
  log.

The board view sits beside the stage from the `xl` breakpoint up and below it on
narrower screens.

**What each message becomes** (`src/adapters/charivo-game-source.ts`, a
`ShowEventSource`):

- `notify`: first a reflex, then a line. The adapter calls `body.react()` (priority
  `reflex`, held 1,500 ms or the time left to the deadline if shorter, expression
  from the affect hint, intensity from the urgency, and the map entry's motion
  if it has one), then emits an agent event
  that the Director queues, paces, ignores or drops like any other. The reflex
  shows even when the Director ignores the event; it never takes the floor and
  makes no LLM request. With `speak: false` the adapter stops after the reflex
  and emits no event, so the game can ask for a reaction without a line.
- `context`: a silent `brain.submit` with `respond: "silent"` and
  `history: { replaceKey: "game:state" }`. It replaces the previous state in
  history and never becomes a line.
- The feed going offline (a dropped socket, or the toggle): if this show wrote a
  game state, that history slot is replaced with one silent note that the feed
  is offline, so later lines are not prompted with a board that is no longer
  reported.

A line's start and end go back to the game through `src/app/lib/line-reports.ts`.
Just before it emits an event, the adapter hands it over with the notify's id
(the `onEvent` option). The Director logs that same object in its `decision`
entry, so the reports find the line it became and follow it by its id. They
read only what the Director already logs through its `subscribe`, so the
Director decides every line exactly as it did before.

| Director log                                                       | Report sent to the game                              |
| ------------------------------------------------------------------ | ---------------------------------------------------- |
| `line-start`                                                       | `line` `started`                                     |
| `line-end`, any status: spoken, cut or failed                      | `line` `over`                                        |
| `line-dropped` in the queue, `stale` or `superseded`               | `line` `over`                                        |
| `decision` with `ignore`, any reason                               | `line` `over`                                        |
| the snapshot status leaves `running` (the show ends or is stopped) | `show` `running: false`, which ends the page's waits |

**The deadline.** A notification expires at `sentAt + ttlMs`, never later than
`now + ttlMs`. Past it, the adapter drops the message: no reflex, no line. The
reflex hold is limited to the time left. The event carries the deadline as
`expiresAt`; the Director checks it again (an event past it, or one whose deadline falls
before the pacing rules allow any line to start, is ignored as `expired`,
before it can interrupt idle speech) and the queued line keeps it, so a
line that waits too long is dropped as stale. Both processes run on one machine,
so `sentAt` and the browser's clock are the same clock.

**The affect map.** The game sends a semantic label (`happy`, `sad`, `nervous`,
`relieved`) and `HARU_AFFECT_MAP` in `src/app/lib/character.ts` maps it to a
face, and a big moment to a motion too (a win's laugh bounces, a boom droops),
through `charivo.setAffectMap()`. The guess's face-only reflex and its
announcement are `nervous`, and a guess that comes up safe is `relieved`. A big
cascade from a certain move is `happy`, and now that its line is gated it is
`high` too, so it shows the laugh and its bounce rather than the smile. The map also names `surprised` and
`angry`, which the current game does not send. The game never names an
expression id and never sends `avatar:*`. An unmapped label resolves to nothing
and only the line is queued.

**The scripted fallback.** The scripted game events emit only while their
toggle is on and the live game is not connected. Going offline clears the live
state first. A show started with the live game connected runs the Minesweeper
plan, so the fallback stays silent for that whole show even if the game drops.

**Control plane, show to game.** The show reads
`GET /.well-known/agent-card.json`, then calls `POST /a2a` with `SendMessage`
(text `start board <difficulty>`, where the difficulty is `beginner` or
`intermediate`), `GetTask` and `CancelTask`. The message must carry exactly one
play-style data part: `digest` (at most 200 characters), `riskMargin` (0 to
0.15), `hesitationMs` (an integer from 2,000 to 3,000), `flagMines`, `opening`
(`corner` or `center`) and `skill` (`novice`, `casual` or `expert`). The game keeps no copy; Haru's style is
`HARU_PLAY_STYLE` in `src/app/lib/character.ts`. A missing or malformed part, an
unknown command, or a start while a board runs is `TASK_STATE_REJECTED` with a
reason.

One task is one board. A win and a loss both end `TASK_STATE_COMPLETED`, with the
outcome in the artifact `board-result`: a text line and a data part with
`outcome`, `durationMs`, `guesses`, `llmCalls` and `playerTokens`. There is no
`FAILED` state. A cancel ends `TASK_STATE_CANCELED`, and so does a game fault
("Board stopped on a game fault"; the error itself is never logged). A board's
result also reaches the character as the game's own final `notify`; the task's
artifact reaches the panel.

The operator can start and cancel a board from the panel. During a show with the
live game connected, the show also starts the next board itself, 17 s after the
last one ends, while it is in the Minesweeper segment. When the show leaves that
segment, by its end or by Stop, it cancels the board running then. A board
started from the panel outside the segment is not canceled: it keeps running
after Stop until it ends or you press **Cancel**.

**A2A-shaped, not conformant.** The game follows the v1.0 shape for what it
needs: the `A2A-Version: 1.0` header, `TASK_STATE_*` states,
`ROLE_USER` / `ROLE_AGENT`, text and data parts, and error codes -32001 (task not found)
and -32002 (not cancelable). Known deviations: no streaming (the card says
`streaming: false`, so the show polls `GetTask` for progress), `SendMessage`
always returns at once, and there is no SDK. The official SDK exists
(`@a2a-js/sdk@1.3.0`, repo `a2aproject/a2a-js`, implements spec v1.0.0; checked
on the npm registry and its README on 2026-11-29) and is not used: its server
integration needs `express` as a peer, the package is 4.5 MB unpacked, and its
README does not state browser support for the client.

**Safety.** The process binds `127.0.0.1` only and accepts a request only when
`Origin` is absent or is `http://127.0.0.1:3002` or `http://localhost:3002`, the
rule `/api/chat` uses. Unlike before, this process now holds a key
(`OPENAI_API_KEY`, read only in `src/game/main.ts`). An absent `Origin` is
accepted, so any local process can start boards; that is why LLM calls are
capped at 8 per board and 60 per process. The key and provider error bodies
never reach a frame, a task's text or a log: a failed call logs a fixed message
and the numeric HTTP status, and the chat route turns the OpenAI
SDK's own logging off (`OPENAI_LOG`). Without the key the game runs rule-only.
The same `Origin` rule admits a local process to `/events`, so one that
declares a show before the page does becomes the owner under the data plane's
owner rules: it can end the game's waits early or stall each one up to the
timeouts, and nothing more.

**Budget.** The player's token usage is logged and summed into the artifact's
`playerTokens`; one live call on 2026-12-02 measured 297 tokens (272 prompt and
25 completion) in about 2.8 s. The talker and the classifier share the chat
route, which logs each request's tokens and a running total for both together.
The total restarts with the server, and with a dev reload of the route. A
request that times out or gets no answer is not counted even if it is billed, so
the provider's dashboard stays the authority. The daily allowance on the key is
unconfirmed.

**Status.** Automated tests cover the rules, the solver, the players (with the
network faked), the match and its decisive-moment waits, the outbox timing, the
gated lines and the line waits, the wire parsers in both directions, the A2A
task lifecycle, the server and its show owner, the show-side client and its
reports, the line reports, autoplay, and the floor-gated play simulation above.
Two things were measured live. A narration probe on 2026-12-02 against
`gpt-5.6-terra` (the talker told, in second person, what the game did) got 5 of
5 replies in the first person, and none named a cell the event did not name. The
LLM player made one live call (the figures under Budget). Both predate the
skill: the guess line then read "You had no safe cell", and the LLM player's
prompt said a solver had proven it. A full live show on OpenAI, a full show with
the game running against a real browser and voice, and floor-gated play in any
live show have not been measured.

## The chat route

`POST /api/chat` picks its provider from `VTUBER_LLM_PROVIDER`: unset or
`gemini` uses `@charivo/server/gemini`, `openai` uses `@charivo/server/openai`,
anything else fails the request. The model is pinned for each provider in
`src/app/api/demo-limits.ts` (`gemini-3.5-flash-lite`, `gpt-5.6-terra`). The
OpenAI model accepts `temperature` only with reasoning off, and Charivo's
OpenAI provider always sends one, so the route passes `reasoningEffort:
"none"`. The route also sets `OPENAI_LOG=off` before it builds the OpenAI
client, so the SDK cannot print a provider error body. The browser reaches it
through the remote LLM client (the hook passes `apiEndpoint: "/api/chat"`). It
serves two callers: the talker, and the avatar classifier that picks an
expression and motion for each line. Neither sends tools. Its
limits are about the shape of a request, not its rate:

- a request carries at most 57 messages. The app pins `maxHistoryTurns` to 20
  (40 messages), and the route's cap is derived from the same constant plus
  the input sent on top of that window and headroom for tool messages, so a
  long show does not outgrow the route (Charivo's default of 40 turns would)
- per-message, total-size, tool-count, and tool-argument size caps bound what one
  request can make you pay for
- the model is chosen by the route, never by the request
- a reply is cut to 1,190 characters (at a sentence or word end), so a full
  history of replies still fits the request limits; the arithmetic is in
  `demo-limits.ts`
- a request must be `application/json` (else 415), and a browser request must
  come from `http://127.0.0.1:3002` or `http://localhost:3002` (else 403)
- there is no authentication, no rate limiting, and no request counting
- on a provider error the route logs a fixed message and the numeric upstream
  status only, never the error's text

## Pacing and quotas

Speech costs nothing and has no quota, on either path.

**The local voice** is Qwen3-TTS on your machine, through `POST /api/tts` and
`@charivo/tts/remote` streaming. The route calls `@charivo/server/mlx-audio`,
which picks the model and the voice (Serena) and caps the audio by the text's
length, because the model does not always stop: an empty text ran for 41 s. It
applies the same origin and content-type rules as `/api/chat` and refuses an
empty or over-long text. The speaking style is Haru's `voice.instructions` in
`src/app/lib/character.ts`, or the one that goes with the line's face (excited
or sad, `src/app/lib/line-reaction.ts`). Web Speech takes no style. Lip
sync follows the real audio. The page picks its player once, as it loads, and does not switch during a show: if
the server dies, the lines after that fail.

Measured 2026-12-03 on an M4 with 24 GB, with the model already loaded: in a
3.5-minute show of 14 lines next to the Live2D stage, the first audio came a
median 0.55 s after the request (worst 0.71 s), and each line was generated in
0.60 to 0.74 of its own length. With a video render using the GPU at the same
time, generation took 1.2 to 2.2 times the length, so speech would stutter.
Nobody has judged the sound in a show; the voice was picked from samples.

**Web Speech** (`@charivo/tts/web`) is the fallback. Voice quality and the
available voices depend on the browser and OS, and the example does not pick
one: the browser's default voice speaks. Lip sync is simulated from the text,
because Web Speech gives no audio to analyze. The Web Speech player gives each
utterance a deadline (10 s plus 300 ms per character at the default rate); if
the browser never reports the end of an utterance, the player cancels the speech
and the line fails, so the next one can start.

An earlier design used Gemini TTS. On the demo key, Gemini TTS answered 429 with
a free-tier limit of 10 requests per day for `gemini-3.1-flash-tts`, measured
2026-11-22. A ten-minute show needs dozens of lines, so the show could not run
on that key. A paid key or another TTS provider would also do.

The Director's pacing, set in `src/app/lib/show-plan.ts`:

- `idleAfterMs` (3,000 ms): how long the Director waits, with nothing to say,
  before it asks for an idle line
- `minLineIntervalMs` (9,000 ms): the least time between the starts of two lines
- `failedLineBackoffMs` (14,000 ms): the least time from a failed line's start to
  the next line

These shape the show. They are **not request limits**. A line makes two browser
requests to `/api/chat`: one from the talker and one from the avatar classifier.
Both count against the same key. On Gemini the model's stated quota on the demo
key is 15 requests per minute; the most browser requests to `/api/chat` seen in any 60 s
window was 12 (see [the 2026-11-23 run](#avatar-director-measured-2026-11-23)).
That is observed browser traffic, not proof that the limit holds: retries on the
provider side are invisible to the browser. The OpenAI path's rate limits have
not been measured.

A failed line (a provider 429 or 503, which the chat route returns as a 500, a
client timeout, or speech that fails or stalls) is logged, counted, and skipped.
It is not retried, and the show continues on schedule.

## How it works

The code is three layers with an import rule, so the middle piece can be lifted
into another app:

| Layer                   | Path            | May import                                                                                                                                                                                         |
| ----------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Director (portable)     | `src/director/` | its own files only (tests also `vitest`, `node:*`)                                                                                                                                                 |
| Game (Node process)     | `src/game/`     | `ws`, `node:*` and global `fetch`; no `openai` SDK. `a2a.ts`, `play-style.ts` and `minesweeper/board.ts` import nothing, and `protocol.ts` imports only `board.ts`, so the browser can import them |
| Charivo cascade adapter | `src/adapters/` | `@charivo/core` (types), `../director`, `../game` (types)                                                                                                                                          |
| App                     | `src/app/`      | Next.js, React, `@charivo/*`, the layers above                                                                                                                                                     |

`src/director/boundary.test.ts` enforces the Director's rule only; the other two
rows are convention. The Director uses the global
`setTimeout` and `Date.now` and nothing from the DOM, React, or Charivo.

**Two contracts**, both defined in `src/director/types.ts`:

- `CharacterPort`: `speak(input)` takes the line's typed input (`LineInput`, the
  shape of a brain input) and settles when the line is over, with a status of
  `"completed"`, `"cancelled"` or `"failed"`; `interrupt()` resolves once the
  audio has stopped and rejects if it could not be stopped.
- `ShowEventSource`: `start(emit)` and `stop()`. A source calls `emit(event)`
  whenever it has something. It carries no transport types.

**All four inputs are sources.** Two are passed in as `sources`, typed so they
can emit only `chat` and `agent` events: the chat box (`createPushSource()`) and
the scripted viewers emit chat, and the scripted game events and the live game
source (`createCharivoGameSource`, see [Game Brain](#game-brain)) emit
agent events. Two are created
by the Director itself and emit internal events: the idle timer (`idle`, 3 s after
a drain finds nothing to say) and the segment scheduler (`segment`, at each
segment start). The Director starts every source on `start()` and stops each one
once when the show ends.

**The head and the body are split.** The talker, the cascade brain over
Charivo's LLM manager, has no tools and writes only the line. The brain's
`review` then asks `@charivo/avatar`'s classifier for the line's expression and
motion with a second LLM call, and returns them with the voice style that goes
with the expression: the face and the motion show as the line is sent to the
voice, which says it in the matching style (`src/app/lib/line-reaction.ts`). The
line waits for that call. In two shows on `gpt-5.6-terra` (2026-12-03) it took a
median 1.6 s (1.2 to 2.0 s, 22 calls), one more call passed the 2.5 s limit, and the
reply before it took a median 2.2 s (17 calls). On `gemini-3.5-flash-lite` 12 lines
outside a show took 0.6 to 0.8 s each. The classifier sees only the line: in those 12,
run on both models, both read "2 plus 2 is 4, Mika!" as excited. A call that
fails or passes the limit is logged, and the line goes out in Haru's own style
with no new face. The classifier is a second remote LLM client to the same
route, so its requests share the talker's quota. A line about a game event skips
it: the game's own affect hint (`sad` for a boom) gives the face and the voice
(`src/app/lib/line-hints.ts`), so that line starts about 1.6 s sooner and its
face agrees with the reflex. It names the face by id, so the map entry's motion
(Droop for that boom) plays once, with the reflex, not again as the line starts.

**Gaze is a rule, not an LLM decision, and not the mouse** (`src/app/lib/gaze.ts`).
While a show runs she reads the chat as she works out an answer to it and gives
the answer to the viewers, watches the board in play and the cell she is about to
pick, splits talk about her play between the board and the viewers, and glances
at a super chat or a boom. The direction comes from where those are drawn, in
either view. It is an `ambient` claim through `charivo.react()`, so any other
gaze wins. The eyes follow it and the head turns a little after them (Iki's own
follow, about 10° at a full turn), on top of the idle drift.

The hook logs each expression and motion to the browser console with an
`[avatar]` prefix. Only the classifier of the package's
[Text-Driven Director](../../packages/avatar/README.md#text-driven-director) is
used.

**"Speaking" is derived, not read.** The Director never reads Charivo events. It
is busy from calling `port.speak()` until that promise settles, and it starts a
line only when it is not busy. (The stage's status indicator is separate: it
shows "speaking" while TTS audio is active, between `tts:audio:start` and
`tts:audio:end`, and "thinking" while a line is in flight with no audio.) The
cascade adapter makes that true: a brain turn settles once its reply has been
spoken, cut or has failed, and `brain.submit(input).done` never rejects. The
adapter maps the turn's `BrainTurnResult` onto the port: `completed` and
`cancelled` carry over with the reply's text, `failed` (a generation, render
or TTS failure, or a reply that `review` withheld) is `"failed"` with the
error's message, and `silent` is also `"failed"`, because every line asks for
a reply (`respond: "must"` on events, the default on chat and cues). The
adapter is the only submitter, so a cancelled turn can only come from the
Director's own `interrupt()`, which is `brain.interrupt()`.

If `interrupt()` rejects, audio may still be playing, so the show ends as
`failed` and the adapter refuses every later line. The only recovery is a page
reload.

**The policy** (`src/director/policy.ts`, pure) ranks and filters events:

| Input                             | Priority    | Ignored when                                                                                                                                       | Expires                                         |
| --------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Ending cue                        | -1 (lowest) | never                                                                                                                                              | no                                              |
| Segment cue                       | 4           | never                                                                                                                                              | no                                              |
| Super chat, or `high` agent event | 3           | empty; agent event past its own deadline or before the earliest permitted start (`expired`); queue full, not counting the agent's own lower-priority lines it drops (a repeat viewer or source is not limited) | chat never; agent at its deadline, at most 30 s |
| Chat, or `normal` agent event     | 2           | empty; agent event past its own deadline; same viewer or source within 10 s; queue full                                                            | chat never; agent at its deadline, at most 30 s |
| `low` agent event                 | 1           | as `normal`                                                                                                                                        | at its deadline, at most 30 s                   |
| Idle filler                       | 0           | anything is playing or waiting                                                                                                                     | n/a                                             |

The queue holds at most five chats and three agent events. Equal priorities are
spoken in arrival order. A super chat or `high` event interrupts idle filler, a
`high` agent event also a line about that agent's own earlier event (a boom or a win cuts
the line about the guess before it), and only if 15 s have passed since the last
interrupt; otherwise it waits in the queue, behind a viewer's chat or a cue. The
line an interrupt was for starts as soon as the cut has settled, without the
line interval. A `high` agent event also drops that agent's lower-priority
events still queued, logged as `superseded`, so older news is not spoken after
it. Queued chat is spoken by priority once the current line ends, so a segment
cue can still go first, and pacing applies. A segment start also discards queued
idle filler. The ending cue ranks last: once it is accepted, new chat and agent
events are ignored (`show-ending`), what was already queued is spoken first, and
the show finishes when the ending line settles.

**Typed inputs.** The brain takes three kinds of input (plus a silent variant of `event`), so no text has to carry
a tag and the character's prompt needs no protocol (`src/director/line-input.ts`
builds them):

- `{ kind: "user", speaker, text }`: a viewer said this; answer them. Kept in
  history.
- `{ kind: "direction", text }`: a private stage direction; act on it, never
  mention it. A direction defaults to ephemeral: it rides on the request that
  answers it and is never stored.
- `{ kind: "event", source, text, respond: "must" }`: something happened in the
  character's world; react to it in character. The brain would answer an event
  by default only when no turn is under way and the character is free, but the Director starts a line
  only when it should be spoken, so it asks for the reply.

Viewer names and text, and agent source names and text, are still flattened to
one line and length capped, because they come from outside the show. Gemini,
the default provider, folds every system message into its system instruction,
so the app creates the LLM manager with `directionRole: "user"` for both
providers and a direction reaches the model as a user turn (see the
[LLM guide](../../docs/guide/llm.md)).

- `{ kind: "event", source: "game", text, respond: "silent", history: { replaceKey: "game:state" } }`:
  the game's `context`. It is stored, replacing the previous state, and never
  starts a reply or a line.

**The cue-echo review.** The brain hands `review` the reply and a snapshot of
the request's `direction` entries before anything is shown or spoken
(`src/app/lib/reply-review.ts`). A reply that repeats a stage direction
verbatim (30 characters or more of it, ignoring case and spacing) makes
`review` throw, so the turn ends `failed` at `generate`, the line is reported
failed ("Reply withheld: it repeated a stage direction") and nothing is spoken.
A paraphrase of a cue is still spoken and can only be counted afterwards.

**A realtime adapter** would satisfy the same port without touching the
Director. `speak()` would send the prompt over the session and settle when the
response ends or is cancelled, and `interrupt()` would cancel the response. Not
built here.

## Architecture

### Mapping to a talker and skill agents

The module follows a simple model of an agent that appears to act on its own:

| Part                                 | Here                                                                                                     |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| Perception                           | the event sources                                                                                        |
| Reflex (cheap, immediate decisions)  | `policy.ts`, which decides without calling a model                                                       |
| Conscious (deliberate, in character) | the cascade brain over Charivo's LLM                                                                     |
| Action                               | `CharacterPort`, then the brain's `perform()` on the body, with the classified expression, motion and style |

The talker is the character. Skill agents are separate processes that do work
the talker should not, such as playing a game. They exchange information with it
like this:

```text
skill agent --- events ---------------> Director --> brain (cascade + LLM) --> body (perform)
skill agent <-- commands (LLM tools) ----------------- brain
skill agent --- async results, as events --> Director
```

One part is **not built**: the command arrow from the talker (the talker
delegating work to an agent through LLM tools). The game agent builds the other
two arrows: its events reach the Director, and the operator or the show's own
segment (not the talker) starts and cancels its tasks over an A2A-shaped control
plane (see [Game Brain](#game-brain)). The game agent is a real Minesweeper
player, not a script.

### Where this could go

- **A2A.** The game builds a hand-written, A2A-shaped control plane and an event
  source. Still missing: the official SDK and a conformant client (streaming,
  push), and the talker issuing commands through LLM tools. Nothing in the
  Director would change.
- **An event loop, not a graph workflow.** The Director reacts to events in
  continuous time and can be interrupted mid-line. A graph workflow models
  discrete steps, which fits inside a skill agent but not the show loop.
- **A single-writer assumption.** The Director assumes it is the only thing that
  starts turns. Companion's realtime voice breaks that, because a human starts
  turns there by speaking. Before Companion adopts the module, the port will need
  a way to report activity it did not start.

## Findings: non-user input

Before the brain/body split, Charivo's one way to give the character input
stored every input as a `user` message. A stage
direction or a game event therefore looked like something a viewer said, and
this example worked around it with an envelope of text tags
(`[CHAT]`, `[DIRECTOR]`, `[EVENT]`), a protocol in the system prompt and a
wrapper around the LLM client. The question was whether Charivo needed a core
primitive for non-user input. The three findings below were the answer's
inputs; each is now answered by the API the example runs on:

- **Cues and events were stored as `user` turns.** They counted against
  `maxHistoryTurns`, pushed real chat out of the window, and an interrupted
  cue stayed in history as a direction the model never finished. Answered by
  typed inputs: a `direction` is ephemeral and never stored, a viewer's `user`
  input keeps its place, and an unheard reply is taken back out of history.
- **There was no hook between the LLM reply and the speech.** The app had to
  wrap the LLM client to withhold a reply that repeated a cue. Answered by the
  brain's `review`: it sees the reply and the request's directions before
  anything is presented, and can replace the reply, drop it, or throw.
- **The app could not see a line's life.** It derived "speaking" from a settled
  input call and a handful of speech events. Answered by `performance:*` and
  `floor:changed`, plus the `BrainTurnResult` a turn settles with. This app
  uses `performance:start` for the caption.

What stays true is that a cue the model paraphrases is still spoken: `review`
catches a verbatim echo, not a paraphrase.

The automated tests cover sequencing and input typing against scripted
replies: one line at a time, nothing cut, the show reaches its ending, a
direction sits in the request as an ephemeral `direction` entry and is never
stored, and `review` withholds a verbatim echo. They do not show how a real
model handles cues, or anything about browser audio. Those need a live run.

The Director panel counts cue leaks on every spoken reply: a reply that
contains the word "director". A reply that repeats a cue verbatim never gets
that far: `review` withholds it, and it shows up as a failed line ("Reply
withheld: ..."). So the leak counter mostly catches the word "director". It
cannot catch a paraphrase, and it also flags an innocent "film director".
Every reply in the live runs is also read by hand for cue disclosure and for
treating a cue or event as a viewer's words.

### Results

Measured 2026-11-22 on the demo key, on the earlier envelope build (before the
brain; the typed-input build has not been re-run live), with the production build (`next start`) in
Chromium driven by Playwright on macOS. Speech used the default Web Speech voice
(Samantha, en-US). Nobody listened: "spoken" below means the browser reported
`speechSynthesis.speaking` for the line and the Director logged it completed.

**Run 1, no input (criterion 1).** Both scripted sources off, nothing touched
after Start.

- The show reached `finished` 631 s after Start. The ending cue was queued at
  600 s, waited for the idle line in flight, and started at 608 s.
- Segments ran in order: opening at 0 s, the three topics at 60, 240 and 420 s,
  the ending at 600 s.
- Lines spoken 24, cancelled 0, failed 0, ignored 0, cue leaks 0. Every segment
  had its cue line plus recurring idle lines (2, 5, 7 and 5 for the opening and
  the three topics), and the ending line was spoken.
- No two lines overlapped and none was cut. The longest stretch without speech
  while running was 31 s; a line usually took several seconds of "thinking"
  before speech. A later measurement of that tool-based build (2026-11-23, 11
  lines) found a median of about 3.55 s (2.5 to 4.2 s) from the talker request
  to the start of speech, with 2 to 3 chat requests per line at about 1.25 s
  each. The longer figure first reported here did not reproduce.
- Verdict: autonomy demonstrated, with the caveat above that it was observed
  through `speechSynthesis`, not heard.

**Run 2, scripted viewers and game events on (criteria 2 and 3).** Stopped by
hand at 371 s.

- Lines spoken 16, cancelled 2 (the cut idle line and the line in flight at
  Stop), failed 0, ignored 0, cue leaks 0.
- All six scripted viewer messages were answered. A chat sent while a line was
  playing was marked queued and answered after that line ended, behind two
  higher-priority items that were already waiting (a scripted super chat and a
  high-priority game event), as the priority order says.
- A super chat sent during idle filler cut it (logged cancelled, not failed) and
  was answered in the same second.
- Of four game events, two got reaction lines and two were dropped as stale
  after waiting past `agentMaxAgeMs` (30 s) behind chat. Events appeared only in
  the Director panel, never as viewer messages.

**Leak review.** Every spoken line of run 1 (24) and every Haru line in run 2's
transcript (run 2 recorded 16 lines spoken and 2 cancelled) were read: none contains a
tag, the word "director", or "stage direction", and none answers a cue or an
event as if a viewer had said it.

**Is a core non-user-input primitive warranted? Not yet.** On the cascade path
the envelope held: 0 leaks in run 1 (24 lines, driven only by cues) and in run 2's
transcript (16 lines spoken, 2 cancelled). What the workaround could not fix was
structural rather than behavioral: cues sat in history as `user` turns and used
up `maxHistoryTurns`, and an interrupted cue stayed there. Neither broke this
show, and typed inputs have since removed both. Revisit when the Director moves
to Companion's realtime path, where the provider owns the history and a person
speaks too, so a cue sent as `user` text cannot be told apart from them.

### Avatar director, measured 2026-11-23

Haru was the Live2D sample model then, so the ids below (F01..F08, TapBody) are
that model's; she has worn Iki's Twin since 2026-12-04.

After the avatar moved from LLM tools to the text-driven director, which classified
while the line was spoken; since 2026-12-03 the line waits for the classification
instead (see [How it works](#how-it-works)), and these runs were not repeated. Production
build, headless Chromium with `fetch` and `speechSynthesis` instrumented, both
scripted sources on, `gemini-3.5-flash-lite`. Two runs, the second after one
prompt change. Both classified on the reply's first speech event; the trigger later moved to
the performance's start (emitted after the line is rendered, just before
speaking), and no run was repeated after that. "Selected" below means the event was
emitted on the bus; it is not confirmed playback, because the render manager can
still decline a selection at its catalog or debounce checks.

- **Latency.** From the talker request to the start of speech: median 1.29 s
  (1.04 to 1.75 s, 19 lines) in run 1 and 1.17 s (1.02 to 1.60 s, 18 lines) in
  run 2, against about 3.55 s for the tool build. Each line made exactly one
  talker request. The avatar expression was emitted a median of about 1 s after
  the utterance started.
- **Silence between lines.** Median about 4.1 s (run 2: 4.07 s; idle gaps 4.05
  to 4.55 s; lines already queued followed about 1 to 2 s after the previous one),
  against about 11.5 s for the tool build. This is a combined measurement: the
  builds differ in idle wait (8 s to 3 s), in the pacing floor, and in requests
  per line, and the runs did not isolate them. Most of the drop likely comes
  from the shorter idle wait. It is not a measure of the director alone; the
  request-to-speech latency above is the direct talker comparison.
- **Requests.** At most 12 `/api/chat` requests in any 60 s window, in both runs,
  beside the key's stated 15 per minute. This is observed browser traffic, not
  proof that the limit holds.
- **Live HTTP failures.** None in either run besides the one injected below, and
  no 429 in the server output. Avatar requests share the talker's quota, so a
  live 429 could still land on either.
- **Selections (run 2, 16 completed lines, opening line excluded).** An
  expression on 16 of 16 lines (F01 12, F02 2, F06 1, F08 1); a motion on 12 of
  16 (TapBody[0] 9, TapBody[1] 2, TapBody[2] 1); classifier failures 0 of 16. No
  expression read as wrong. Motions fit about 10 of 16 lines, and the main miss
  was an unwarranted TapBody[0] on a calm line.
- **The prompt change.** Run 1 picked a motion on 16 of 16 lines. The one change
  was telling the classifier that most lines need no motion; run 2 is after it.
- **Failure.** The test script answered the opening line's classifier request
  with a 500. The line still completed and the next line started as usual. No
  other failure case was exercised.

## Credits

`public/broadcast/room.jpg`, the broadcast view's room, was generated with
OpenAI's image model for this example.

Haru wears Twin, the twin-tails model drawn and rigged with
[Iki](https://github.com/zeikar/iki) (MIT). `public/iki/hero.iki` is a link to
`examples/web`'s copy, so refreshing Iki there updates both apps. Its
expressions and motions carry their own descriptions, which the avatar
classifier reads from the file; `HARU_AFFECT_MAP` and the voice styles name its
expression ids and motion groups, and a test fails if the file stops having
one of them.
