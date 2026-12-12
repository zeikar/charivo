# Charivo VTuber

An autonomous AI VTuber built on Charivo's public API. It runs a scripted
ten-minute show on its own: Haru, an [Iki](https://github.com/zeikar/iki)
character, opens the stream, talks
through topics, answers a mock viewer chat, reacts to game events (scripted, or
from an optional game process that plays real Minesweeper boards or High-Low
decks, the game picked in the Director panel), fills quiet moments, and says
goodbye. A Director panel next to the stage shows every decision the show
makes.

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
  boards or High-Low decks with a Player Brain, one game per task, feeds the
  show events about the play and takes its tasks over an A2A-shaped control
  plane; the operator picks the game in the Director panel, and the show plans
  its game segment around the pick (see [Game Brain](#game-brain))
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
Haru in her room, the chat, her line as a subtitle, and the game, a board or the
High-Low table, while there is one, with no controls. **B** or **Esc** comes
back. The picture is the largest 16:9 box that fits the window, with black
around it. The show runs in this tab, so capture this window in OBS, with the
browser full screen or its toolbar cropped; the page opened as a browser source
would run a second show. Errors and the Director show only in the operator view.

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
game spends that key on Minesweeper's forced guesses and High-Low's decisive
calls; without it, it plays rule-only and makes no paid call. A key already
exported in your shell wins over the file, so unset it if you want the file's
key. Then turn on **Live game** in the Director panel (off by default), pick the
game (Minesweeper by default, or High-Low) and, for Minesweeper, a difficulty
(intermediate by default), and use **Start board** or **Start deck** and
**Cancel** there. **Start deck** is off, with a hint beside it, while a running
show is in its game segment, since the segment starts the decks itself and a
manual one would bypass the fit and the round count; Cancel stays on, and
**Start board** stays on. With it off or the
game not running, the show behaves as before; with it on and connected, Start runs that game's show plan, whose long
game segment starts the game's tasks by itself (see
[Game Brain](#game-brain)). A game already in play when the show starts decides
over the pick, and the select then follows it: a page reloaded mid-deck shows
Minesweeper in the select, but the server replays the live deck's frame, so the
show runs High-Low's plan. The page shows that deck but does not track it, so
autoplay does not count it as a round or cancel it at the segment's end. The Game select is locked while a Start or Cancel is
in flight or a task this page started is live, while a show is starting, and
while a show on a game's plan runs or stops. A task started from elsewhere
(another page, or a direct request to the game) locks nothing and is not
covered by that. The script is
`node --env-file-if-exists=.env.local --experimental-strip-types
src/game/main.ts`, checked on Node 26.8.1. On Node 22.13 to 22.17, the repo's
minimum, the Node docs say that flag is what enables it; that was not run here.

**The show spends the key unattended.** Once started it keeps making chat
requests, with nobody typing, until the ending segment finishes (at least ten
minutes) or you press **Stop**. A connected game adds its own spend, up to the
caps under [Safety](#game-brain).

## Game Brain

A separate Node process (`src/game/`) on `127.0.0.1:3003` hosts game modules,
Minesweeper and High-Low. One task runs one game, a board or a deck, and one
task runs at a time; the start command picks the game. It talks to the show
over two planes on one port. "Brain" names three things here:
`src/game/brain.ts` is the A2A task lifecycle, `PlayerBrain` is the move
chooser, and the Character Brain is Charivo's cascade brain that speaks.

**Two brains.** The **Player Brain** (in the game process) chooses moves. In
Minesweeper a solver opens every cell it can prove at the play style's skill,
and a language model is asked only to pick among near-tied forced guesses; in
High-Low a rule takes the likelier call on exact odds, and the model is asked
only on close calls and big pots (see **High-Low** below). The **Character
Brain** (Haru, in the browser) narrates the play as her own, from second-person
game events such as "You opened D4". She never decides a move and the talker
issues no commands. The two are coupled: the show tells the game when the line
about a game event has started and when it is over, and the Player Brain waits
for that. High-Low waits for every line it sends, so no turn begins until the
line about the last one is over, and no card turns while any line is being
spoken or waits in the Director's queue; Minesweeper waits only at its decisive
moments, before a guess's click, after a big cascade, and before the next task (see **Floor-gated play** below).

**Modules under `src/game/`:**

| File                    | Role                                                                                                                                                  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `brain.ts` | The A2A task lifecycle: hosts the game modules, one game per task and one task at a time; the first module that claims a start command runs it |
| `lines.ts` | The game-neutral line both games offer: the draft, the candidate with its `gate` and `toEnd`, the spoken, gated and waited TTLs, and the helpers that build them (`gated` for a `high` line the game waits for, `waited` for one that keeps its urgency and is waited for until it is over) |
| `rng.ts` | The seeded PRNG both games use, for the mines and the shuffle. Imports nothing |
| `player.ts` | The `PlayerBrain` interface and the hybrid player, shared by both games; Minesweeper's `certainMove` and rule player |
| `llm-choice.ts` | One model call that picks among numbered options, for both games' LLM players: the request, its timeout, the per-task and per-process caps, and the usage log. The only game file with the key and the network call |
| `outbox.ts` | Every frame the game sends and all of its timing, including the waits for Haru's lines and for a quiet floor, followed through the show's reports; one outbox for the process, whichever game runs |
| `minesweeper/game.ts` | Minesweeper as a module: the `start board` command, its play-style part, and the `board-result` artifact |
| `minesweeper/board.ts` | The rules: seeded board, first-click safety, cascade, flags, win and loss. Beginner is 9x9 with 10 mines, intermediate 16x16 with 40. Imports only `rng.ts` |
| `minesweeper/solver.ts` | Analysis of the public view, as deep as the skill allows: proven safe cells, proven mines, and the mine chance of every other hidden cell |
| `llm-player.ts` | Minesweeper's LLM player on `llm-choice.ts`: its prompt, and the cap and filter on the model's reason |
| `play-style.ts` | How the persona plays Minesweeper; the show sends it with each board. Imports nothing |
| `match.ts` | Plays one board: observe, analyze once per revision, ask the player, check, apply, publish |
| `salience.ts` | Minesweeper's lines: a pure ranking of what a move is worth saying, the second-person texts, and which lines the game waits for (`gate`) |
| `high-low/game.ts` | High-Low as a module: the `start high-low` command with its optional round, its style part, and the `high-low-result` artifact |
| `high-low/deck.ts` | The rules: a seeded 52-card deck of which `HIGH_LOW_CALLS` (10) calls are played, runs, pushes, busts, cash-outs and scoring, and the exact odds in every view. Imports only `protocol.ts` and `rng.ts` |
| `high-low/style.ts` | How the persona plays High-Low; the show sends it with each deck. Imports nothing |
| `high-low/player.ts` | What makes a turn decisive, the legal actions, and the rule player |
| `high-low/llm-player.ts` | High-Low's LLM player on `llm-choice.ts`: asked on decisive turns only, and its reply is the choice alone |
| `high-low/match.ts` | Plays one deck turn by turn: the opening line for the deck's round, then decide, check, apply, publish, the turn, reveal and banked frames, the `talkEvery` count of routine cards, and the waits for every line and for a quiet floor |
| `high-low/salience.ts` | High-Low's lines: the second-person texts and their urgencies, with the deck's two opening lines, round 1's and a later round's. Every line is one the game waits for until it is over |
| `server.ts`, `main.ts` | The HTTP and WebSocket listener; `main.ts` reads the key and builds each game's player |
| `protocol.ts`, `a2a.ts` | The wire shapes, the show's frames back to the game included; both import nothing the browser cannot load |

**The players.** `PlayerBrain<O, A>` has one method, `decide(observation,
{ signal, deadlineAt })`, over the game's own observation type `O`, and answers
`{ action, reason, by }` where `by` is `rule`, `llm` or `fallback`.
Minesweeper's observation is the board's view with the solver's analysis;
High-Low's is the turn's view alone. In Minesweeper, kind (opening, certain,
guess) and risk are derived by the match from the solver, never reported by
the player. Three Minesweeper players ship:

- the rule player takes the certain move when there is one, else the
  lowest-risk guess
- the LLM player (`gpt-5.6-terra`, 6 s timeout, 150 completion tokens) picks one
  of at most four near-tied candidates and gives a short reason
- the hybrid player, which High-Low shares, asks the LLM only when
  `shouldUseLlm` says the turn is a real choice (`defaultShouldUseLlm`: no
  certain move, and two or more candidates within the play style's risk
  margin), else the rule player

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
per-task cap sends the rest to the rule pick.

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

**High-Low** (`high-low/`). One task plays one 52-card deck, shuffled from the
task's seed. Aces are high; suits never matter.

- A deck is a series of runs. A card lies face up; each turn the player calls
  `higher` or `lower` on the next card, or cashes out.
- A card of equal rank is a push: it is turned, the run goes on, and the points
  do not change.
- A run starts at 100 points (`HILO_BASE_POINTS`). A right call multiplies it by
  the call's fair odds with pushes set aside,
  `(higher + lower) / cards on the called side`, counted over the cards still
  in the deck. The multiplier stays unrounded; a run's points are
  `round(100 x multiplier)`, capped at 999,999,999 (`HILO_MAX_POINTS`),
  because legal calls can multiply past the safe integers. No player here
  comes near it.
- Cashing out is allowed on any turn once the run has a right call. It banks
  the run's points, and the next run starts on the same face-up card.
- A wrong call busts the run: its points are lost, and the next run starts on
  the card that busted it.
- A deck plays `HIGH_LOW_CALLS` (10) calls from the 52-card shuffle. The cards
  past the last call stay face down, and still count in the odds, so a late
  call faces the whole deck's remaining mix. The last call ends the deck, and a
  run with a right call is then banked as it stands.

A single call that can win pays its odds, so that call is break-even on
average, before rounding and below the cap. A call on a side with no card
cannot win, and at the cap a right call adds nothing. This says nothing about
when to bank: every run starts on a fresh 100, so a cash-out also buys a new
stake. The rule player is a persona, not a score maximiser, and no test asserts
break-even.

**The High-Low player** (`high-low/style.ts`, `high-low/player.ts`). Every
card turned is public, so each turn's view carries how many cards left are
higher and lower than the face-up card, and the player needs no analysis. The
show sends a High-Low style with each deck: `digest`, `hesitationMs`,
`closeMargin`, `bigPot` and `talkEvery`. Haru's (`HARU_HIGH_LOW_STYLE`) has a
0.1 close margin, a 300-point big pot, a 2.5 s hold and a `talkEvery` of 3.
`talkEvery` is how often a routine card gets a line (see **Floor-gated play**):
an integer of at least 1, 3 when the style omits it, and 1 is a line on every
card. The call count and the round fit (see the simulation under
**Floor-gated play**) are measured for Haru's value, so a style that talks more
can have its last deck canceled as the segment ends. The match derives whether
a turn is decisive from the odds and the pot, never from the player, checked in
this order:

1. With no card left above or below the face-up card, every draw is a push and
   the turn is never decisive.
2. `pot`: the run has a right call and at least `bigPot` points, and the
   likelier call wins less than 80% of the time (`SURE_CALL`), pushes aside.
3. `close`: both calls can win, and their chances, pushes aside, differ by at
   most `closeMargin`.

So a 300-point run on an even call is a `pot` turn, not a `close` one. The rule
player cashes out on a `pot` turn and otherwise takes the likelier call,
`higher` on a tie and when only pushes are left. The hybrid asks the LLM on
decisive turns only. On a routine turn the match replaces any answer but the
rule's, and an illegal or failed answer becomes the rule pick, marked
`fallback`.

The LLM (`high-low/llm-player.ts`) is offered at most three options, higher,
lower and, once the run has a right call, cash out, each with its exact chance
and what it pays, beside the cards left, the run, the banked total and the
style's digest. It shares Minesweeper's model, 6 s timeout, 150-token
completion cap and call caps, with its own static prompt and a strict static
schema whose one field is `choice`. So the LLM's reply is the choice alone,
and no model text is spoken in High-Low: its lines are built from the
validated action and the deck, and give the kind of decision (a close call, or
a big pot she lets ride), the same whoever decided. Minesweeper narrates the
LLM's reason once it is capped and filtered; High-Low does not, because its
announcement is spoken before the card turns, and a reason such as "the next
card will beat this one" passes any word filter while predicting the outcome.

Measured with the rule player in Haru's style on seeds 1 to 1,000
(`high-low/player.test.ts`), at 10 calls a deck, the mean per deck:

| Per deck                                    | Mean    |
| ------------------------------------------- | ------- |
| Close calls                                 | 0.879   |
| Big pots                                    | 0.512   |
| Decisive turns                              | 1.391   |
| Decks with more decisive turns than the 8-call cap | 0% |
| Cash-outs                                   | 0.512   |
| Busts after a right call in the run         | 1.463   |
| Busts before any right call                 | 0.642   |
| Routine calls                               | 9.121   |
| Banked points | 349.244 |

The rule player cashes out every big pot, so those two rows match. Over the
cap, the per-task cap of 8 calls sends the later decisive turns to the rule
pick; at 10 calls no deck of the 1,000 goes over it, where a 51-card deck was
over it in 41.4% of them. These figures follow the rule player's choices: an
LLM that lets a big pot ride changes which later turns are decisive, so a deck
with the LLM can differ.

**Floor-gated play.** The floor is the right to speak, held by the line Haru is
saying, whoever asked for it: a game line, a viewer's answer, idle talk. A
waited line is a game line the game waits for, holding play until the show
reports that line over. The show reports each line's start and end, and, for
High-Low, whether any line holds the floor or waits for it in the Director's
queue (see the data plane below). The two
games wait differently: Minesweeper at a few decisive moments, High-Low for
every line.

In Minesweeper, three kinds of line are gated, marked with `gate` by
`salience.ts`: the guess announcement, the line naming a cascade of 15 cells or
more, and a board's end line (boom or win). One line per move names a cascade:
a guess's result already does, and a certain move or an opening that also
crosses the near-win threshold gets one line saying both. Minesweeper's certain
moves never wait, so routine play goes on while she talks. Its gated lines
follow one rule:

- They are `high`, so they cut idle filler. A `high` game line also cuts the
  game's own line in flight, which is why a guess first waits for the line she
  is speaking.
- Their `ttlMs` is `GATED_TTL_MS`, so one starts while the game still waits for
  it, or never.
- The outbox sends one at once, whatever the spoken gap says, and drops a held
  routine line as old news, so no wait includes gap time. A gated line still
  counts toward the spoken gap, which keeps the routine line after it clear of
  the previous one.

| Moment                                            | Waits on                                                                        | A silent show     | Longest                                |
| ------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------- | -------------------------------------- |
| Guess, before the reflex                          | the game line she is speaking when the turn begins, routine commentary included | 0                 | 17 s from that line's `started` report |
| Guess, before the click                           | the announcement                                                                | 12 s              | 29 s                                   |
| Cascade of 15 cells or more, before the next move | the line naming the cascade                                                     | 12 s              | 29 s                                   |
| Next board or deck, before its first frame | the last finished task's end line, of either game | 12 s from the end, 20 s after a deck | 29 s from the end, until over after a deck (the end line is waited for until the show reports it over) |

The cascade pause follows the cascade's wait. An end line's wait is one of two
that outlive a task: a cancel ends the canceled task's other waits and keeps it,
so the next task's opening still waits for it, whichever game it is. The other
is a High-Low line still being spoken (see below).

**High-Low waits for every line.** A deck turns one card a turn, and the next
turn begins only once the line about the last one is over (or was never
started, or can no longer be). One game line is outstanding at a time, so no
game line cuts another, and no card turns while any line is being spoken or
waits in the Director's queue. How much she says is a knob of the style, `talkEvery`, and which lines are urgent is
separate from which are waited for.

*Which cards get a line.* Always spoken, and waited for: the deck's first line,
a decisive call's announcement and its result, a cash-out, every bust,
and the deck's end. A routine
card, a routine turn that comes up right or pushes, gets its line only when it
is the `talkEvery`-th routine card since the deck's last line of any kind. Haru's
`talkEvery` is 3, so two cards in a row turn silently and the third is spoken
about; with 1, every card has a line. A style that omits the field gets 3, so a
`start high-low` request written to the documented schema still starts. The
deck's last call always has its end line.

*The deck's opening line.* It has two wordings, picked by the round in the
start request: round 1's for a plain `start high-low`, which the panel's Start
and the segment's first deck send (the panel's Start deck is off while the
show is in its game segment), and a later round's when autoplay starts the
segment's next deck. Round 1's names the face-up card and the calls to make ("You
started a new deck on the seven of hearts, with 10 calls to make."). A later
round's names no fact of the deck, since the `state` sent just before it has
the card, and says only that she goes on ("You still have time for one more
round of High-Low, so you started round 2."); that claim is the sender's, and
the game never measures the show. Either is `high`, so a viewer's message that
arrives just after it is answered after it, offered on a quiet floor as the deck
shows, and waited for before the first turn.

*Which lines are urgent.* Every line the game always sends is `high`: the
deck's first line, the announcement, the result of the call it announced,
whatever that turns up, a cash-out, every bust, and the deck's end. Only a
routine right call and a routine push keep `low`. Every High-Low line is sent
on a quiet floor, so none cuts a line in flight, and `high` puts none ahead of a
viewer's message already waiting, since none is sent then. It keeps the line's
place against a message that arrives after it: answered first, that message
would leave the line to go stale in the queue, as an opener and an empty bust
did when they were `low`. Making the routine lines `high` would put a line on
most turns ahead of chat for the whole deck. Every High-Low line has
`WAITED_TTL_MS` (18 s), above the Director's 14 s failure backoff, so a line
sent just after a failed one is not refused as expired, and the outbox sends it
at once, whatever the spoken gap says.

*A card turns only on a quiet floor.* The game process sees only its own lines,
and a viewer's answer can start between two silent cards. So the show reports
whether any line holds the floor or waits for it in the Director's queue, and a
quiet floor is one with neither. A queued line counts because a viewer's
message waits out the Director's 9 s line interval with no line in flight: a
game line sent then was spoken after it, or ran out its TTL behind it. The cost
is that the deck holds until the queue is empty, so a chat that never pauses
holds the deck, and can get its last deck canceled at the segment's end. The
match waits for a free floor as the last thing before every call's reveal,
after the pending highlight, so a line that starts during the highlight still
holds the card. A decisive call's
announcement and a cash-out wait for a quiet floor too, since their `high`
lines would cut the line in flight. Viewers' answers fill the gaps between her
game lines. Idle talk waits 8 s after a line ends (`idleAfterMs`), longer than
a silent card's 2.2 s, so the silent cards are silent: in the simulation below
she speaks 48% of a deck at `talkEvery` 3 against 65% at 1. With idle talk at
3 s, on 24-call decks, it filled them, 8.6 idle lines a deck, and she spoke
69%. With no show, nothing waits. Minesweeper does not read the floor.

| Moment | Waits on | A silent show | Longest |
| --- | --- | --- | --- |
| The deck's first line, before it is offered | a quiet floor: round 1 opens behind the segment's cue, a later round behind whatever holds the floor 17 s after the last deck's end, often a viewer's answer, and its line would run out its TTL in the queue | 0 | until the floor frees |
| Every turn, before the move cadence | the last game line sent, of any kind | 20 s | until the show reports it over |
| A decisive call's announcement, before it is offered | a quiet floor | 0 | until the floor frees |
| A decisive call's card | the announcement, then a quiet floor | 20 s | until the line is over |
| A cash-out, before its frame and line | a quiet floor | 0 | until the floor frees |
| Every call's card | a quiet floor, whoever holds it | 0 | until the floor frees |
| The next task's first frame | the last end line, and a line a canceled deck left being spoken | 20 s from the end | until over |

A cash-out turns no card, so it has no announcement to wait for; it waits for a
quiet floor after the hold, and its line holds the next turn. A cash-out and a bust of a right call end a
run, and the next run's first frame would otherwise replace the banked or bust
picture under the line, which the next turn's wait for it prevents.

A wait ends when the show reports `over`, or at the bounds in `OutboxTiming`
(values under Timing): the line start wait (`lineStartMs`) until `started`
arrives, then, for Minesweeper's lines, the line speak wait (`lineSpeakMs`),
taken once, since a second `started` does not extend it. The table's 29 s is the
two added. The start wait is what a silent show costs each wait, and it sits 2 s
above the gated TTL, so a line the show can still start is always waited for.
The speak wait is above the longest line Minesweeper's simulation models
(16.6 s). Both are an escape hatch, not pacing: when one fires the game moves
on, and she may still be speaking. With no show (no socket, or only pages with
no running show) the game follows no line and every wait ends at once, so moves
and view frames keep the timing below.

High-Low keeps the start wait, 2 s above its own 18 s TTL (20 s; the TTL
clears the Director's 14 s failure backoff, which would refuse a line sent just
after a failed one as expired), and has no speak wait. The speak wait runs from
the Director's `line-start`, which comes before the reply, the classification
and the audio, so a slow but healthy line could outlast it and be cut by the
next `high` line. A line that never reports over, then, holds the deck until the
show stops, its socket closes or the task is canceled, which the segment's end
does; the cost is a deck that stalls until then, not a line cut.

Edge cases:

- **Skipped.** A waited line that cannot start within its TTL, because a
  viewer's answer, a cue or the 15 s interrupt cooldown holds the floor, is
  dropped as stale (or refused as `expired` when the Director can tell on
  arrival), and its wait ends then. It is never spoken after play has moved on.
  In High-Low the card turns without it. With the floor counting queued lines
  and an announced call's result `high`, no High-Low line was left unspoken in
  the simulation below; live, one can still expire behind a cue, the interrupt
  cooldown or a floor report that arrives late. An expired line still in the
  Director's queue can also be logged `superseded` when the game's next `high`
  line arrives, though it could no longer be spoken.
- **A wait ended early**, by a cancel or by the owner's socket closing: a line
  the show already has can still start until its TTL is up. A canceled deck's
  line still outstanding keeps holding: the next task's opening waits for it as
  it waits for an end line, since the Director may still be speaking it.
- **Routine lines (Minesweeper).** For the first wait of a guess, the outbox
  also follows each routine line it sends on the current task, with no timer
  until it starts. A `started` report marks it as being spoken until its `over`,
  or for the speak wait. A routine line that starts after the turn begins does
  not hold it: it is older news, which the announcement overtakes like any
  `high` game line. High-Low has no such lines: each of its lines is waited for.
- **A hung line.** `started` is the Director's `line-start`, which comes before
  the reply, so a Minesweeper line whose reply or audio hangs holds the game for
  the whole speak wait from that report, and a High-Low line holds the deck
  until the show stops, as above. A failure the Director sees (a provider
  error, a failed voice, a withheld reply) reports `over` at once.

**Timing.** The pacing sits in `outbox.ts` (`DEFAULT_OUTBOX_TIMING`) and the
TTLs in `lines.ts`, beside the Director's own pacing. The show's agent cooldown
is 750 ms, so it only stops a burst; each game paces itself (Minesweeper by the
spoken gap, High-Low by waiting for each line). A gated line that cannot get
the floor in time still expires, as **Floor-gated play** describes:

| Constant          | Value             | Why                                                |
| ----------------- | ----------------- | -------------------------------------------------- |
| Move cadence | 1,200 ms | Between certain moves, and before each High-Low turn |
| Cascade pause | +2,000 ms | After a cascade of 15 cells or more; High-Low turns one card a turn and never uses it |
| Guess hold | 2,000 to 3,000 ms | The style's hesitation, before a guess's click or a decisive call's card turns |
| Pending highlight | at least 1,000 ms | Always seen before the reveal                      |
| Spoken gap        | 11,000 ms         | Minesweeper's routine pacing: its routine line waits this long after the last spoken notify. High-Low does not use it, and it is no longer tied to the Director's cooldown |
| Line start wait   | up to 12,000 ms   | A gated line's wait until `started`; a waited line's is its TTL plus 2,000 ms (20,000 ms) |
| Line speak wait   | up to 17,000 ms   | After `started`, until `over`; Minesweeper only    |
| Reflex gap        | 4,000 ms          | Between face-only notifies                         |
| `state` gap       | 3,000 ms          | Latest state wins                                  |
| Spoken `ttlMs`    | 20,000 ms         | A late Minesweeper routine result is dropped, not spoken stale |
| Gated `ttlMs`     | 10,000 ms         | A line Minesweeper waits for, below the line start wait |
| Waited `ttlMs`    | 18,000 ms         | A High-Low line, above the Director's failure backoff and below its start wait |
| Next task | 17,000 ms | The show's wait after a board or a deck ends |

A task's end line is never held: it goes out with the final move, and the next
task's opening waits for it. The next-task wait (`NEXT_BOARD_DELAY_MS`, in the
app) is above the spoken gap, so the next task's own opening line is not held
behind the end line. One outbox serves the whole process, so its gaps carry
across tasks and games, and a routine line still held when the next task starts
is dropped. A task's `durationMs` counts from its start, so it includes the
waits, the previous task's end line among them.

**A High-Low turn.** The last line sent is over (or dead, or none was sent),
then the move cadence, and the turn begins. A routine turn's frame already
carries the pending call; the pending minimum (1,000 ms) later, once the floor
is quiet, the reveal frame follows, and the card's line, if it has one, goes out
with it. A decisive turn's frame has no call yet; then the face-only reflex and
the decision; then either the pending frame and the announcement, with the
reveal after the later of the hold (the style's `hesitationMs` inside the 2 to 3
s bounds) and the decision plus the pending minimum, then the announcement's
end, then a quiet floor, the announcement itself going out once the floor is
quiet; or, for a cash-out, the banked frame and its line after the hold and a
quiet floor. A turn with a show takes the later of the Director's 9 s line
interval and the line plus 2.2 s (the cadence and the pending minimum) when it
is spoken, and 2.2 s on a quiet floor when it is silent, else until the floor
frees. With no show each line goes out with its reveal and nothing waits.

A known limit: the floor report takes the socket's one-way delay to reach the
game, about a millisecond on loopback, so a line that starts just as the card
turns does not hold it, and a card can rarely turn just as a viewer's answer
begins. No per-reveal handshake closes that.

Minesweeper's routine lines are paced by the spoken gap: the game itself drops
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
9 to 14 s of speech, as a live show measured, and that 9 to 14 s was measured
before the lines were shortened: Minesweeper's simulation keeps it. It has no
chat: live, a gated line can still lose the floor to a viewer's answer, a cue
or the interrupt cooldown, and be skipped.

A second simulation (`src/app/lib/high-low-timing.simulation.test.ts`), on the
same harness (`floor-gating.harness.ts`), plays the High-Low segment of a show
on `HIGH_LOW_SHOW_PLAN` in Haru's style, with the scripted viewers on. Each show
plays the segment in rounds on the autoplay rule: the first deck as the segment
begins, and each next one 17 s after the last one's `over` frame while the fit
below is left, with the start request the app sends for that round. Show `n`
seeds its decks `n`, `n + 200`, `n + 400` and so on. Its model of a line is an
estimate, since the short lines have not been heard live: 2.7 s to the first
audio, 2 s more for a line with no affect hint, which waits for the classifier
(the top of the 1.2 to 2.0 s measured on `gpt-5.6-terra`), then 3 to 8 s of
speech. A second, slow model adds 3 s of speech to every line (6 to 11 s, about
what the 160-character cap allows), and is the one the fit is measured on. Each
show plays with two seats: the rule player, and a stand-in for the LLM player at
its slowest, the late riding seat, whose first 8 decisive turns answer at the
LLM's 6 s timeout and let a big pot ride on the likelier call where the rule
would cash out, with the rule answering at once past the cap, as the hybrid does.
On the first model, shows 1 to 8 pin, for both seats and across every deck of
the segment:

- (a) no card turns before the last game line is over or dead, and no reveal
  lands inside any line the Director is speaking, the game's or not
- (b) every game line the Director started ends completed
- (c) no game line is dropped while it could still be spoken, and none is
  refused

They also pin the order the segment opens in: the segment's cue is the first
line started in it, and no game line starts before the cue ends. The port speaks
canned replies, so this pins the order, not the words; what the cue gets her to
say is checked by the live narration probe. Every deck has exactly one opening
line, round 1's on the first deck and the round line on every later one, spoken
to its end before its first card turns, so the round line is reached: of 29 decks
on the rule seat and 26 on the late riding one, 8 on each are a show's first,
so the round line opens 21 and 18. The seeds also reach an
announcement spoken to its end before its card turns, a cash-out's and a bust's
line each holding the next run's first turn frame, a routine card's line over
before the next turn, a routine card turned with no line, and a card held past
its pending minimum by a line that was not the game's. A speech test plays one
deck a seed on the rule seat at `talkEvery` 1 and at Haru's 3: at 3 she starts
fewer than 2 idle lines a deck and speaks under 0.9 times the share of the deck
she speaks at 1 (measured on 10-call decks: no idle line, 48% against 65%). A
shortest-gap test plays seed 1 on the late riding seat (of seeds 1 to 8, only 1
and 4 have such a pair) with every line 1.5 s long: a result follows its
announcement within 2 s, and nothing is refused.

**Rounds of 10 calls, started while 190 s is left.** `HIGH_LOW_CALLS` is 10, and
High-Low's `nextTaskFitMs` (`src/app/lib/games.ts`) is 190,000 ms: after the
segment's first deck, the next one starts only while at least 190 s of the
segment is left. A deck's length, from its start request to its `over` frame,
was measured as mean / 90th percentile / longest, in seconds, with a throwaway
driver on the harness's pieces that is not in the tree: 200 shows per cell,
seeded as above, with the segment lengthened so every deck started inside the
540 s ran to its end, and each next deck started 17 s after the last ended:

| Calls | Short lines, rule | Short lines, late riding | Slow lines, rule | Slow lines, late riding |
| --- | --- | --- | --- | --- |
| 10 | 91 / 114 / 165 | 106 / 149 / 221 | 110 / 140 / 224 | 129 / 183 / 266 |

A segment's first deck is 15 to 35 s longer than its later ones, since it opens
behind the segment's cue. That table was measured while the floor report
counted lines in flight only. With queued lines counted, the sweep below gives
a mean deck of 96.0 s on the rule seat and 111.8 s on the late riding one on the
first model, and 118.0 s and 137.0 s on the slow one; those means are measured,
not pinned.

The fit is the slow model's late riding 90th percentile (182.6 s), rounded up.
It is a rule for starting a deck, not a bound on its length: a longer deck
started with 190 s left can still run to the segment's end. A sweep plays shows
1 to 200 on both line models and pins, per seat, on the slow one:

- every show's first deck starts as the segment begins
- no deck is canceled: every one ends before the segment does, the closest
  41.0 s before on the rule seat and 6.8 s on the late riding one
- two to four decks finish a show on either seat, and the longest deck is
  223.7 s (show 173, round 1) on the rule seat and 266.0 s (show 59, round 1) on
  the late riding one
- the dead time, from the last deck's `over` to the segment's end, stays under
  the fit plus the 17 s next-task wait, the longest 206.9 s (show 79) on the rule
  seat and 206.5 s (show 174) on the late riding one

On the first model, the one that matched the live show's lines, the same shows
finish 3.535 decks a show on the rule seat and 3.165 on the late riding one,
with 157.6 s and 149.2 s of dead time on average, measured, not pinned: that is
what a live show should look like. Live, the dead time can run a little longer
than in the simulation: the 17 s wait runs from the deck's final frame, but
the start is sent on the app's next step and the fit is checked then. And since the sweep's closest deck ended only
6.8 s before its segment, live a last deck can still be canceled now and then.

No game line was left unspoken in the sweep: it pins that for every
always-sent line and every routine one on both line models and both seats,
17,938 game lines, as shows 1 to 8 do for every game line on the first model
(198 on the rule seat, 193 on the late riding one). Lines were lost before to
a viewer's message waiting in the queue with no line in flight (see *A card
turns only on a quiet floor*): while the floor report covered lines in flight
only, the game read a free floor then and sent; the message tied or outranked
the line, was answered first, and the line's 10 s TTL (since 18 s) ran out behind it.
Counting queued lines closed most of that; the rest were the results of
announced calls sent just before a viewer's message arrived and outranked
them, which making that result `high` closed. What can still expire live is
under **Skipped** in the edge cases.

**Data plane, both directions.** The browser opens
`ws://127.0.0.1:3003/events` directly (loopback, not relayed: Next's App Router
cannot accept a WebSocket upgrade without a custom server, which would replace
`next dev` / `next start`). One JSON object per text frame. The game sends
two messages and one view frame type per game:

| Message   | Fields                                                                      | Limits                                                                                                                                                                                                                                                                                                                         |
| --------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `context` | `type`, `key`, `text`                                                       | `key` is `state`, the one key the game has; sent after a move and coalesced to one per 3 s                                                                                                                                                                                                                                     |
| `notify`  | `type`, `id`, `sentAt`, `urgency`, `ttlMs`, `text`, `affectHint?`, `speak?` | `id` 1 to 64 of `[A-Za-z0-9._:-]`, for correlation only; `sentAt` is the game's clock at emission (epoch ms); `urgency` is `low` / `normal` / `high`; `ttlMs` is an integer from 1,000 to 60,000; `affectHint` matches `^[a-z][a-z-]{0,23}$`; `speak`, when present, is `false` (face only, no line) and needs an `affectHint` |
| `board`   | `type`, `rev`, `cols`, `rows`, `mines`, `cells`, `status`, `pending?`       | `cols` and `rows` 1 to 30; `cells` is `cols` x `rows` characters of `.` `F` `*` `0`-`8`, with every mine `F` on a won board; `status` is `playing`, `won`, `lost` or `canceled`; `pending` is a cell label on the board such as `D4`                                                                                           |
| `hilo` | `type`, `rev`, `status`, `run`, `left`, `calls`, `card`, `higher`, `lower`, `ifHigher`, `ifLower`, `rungs`, `banked`, `trail`, `pending?`, `drawn?`, `outcome?` | `rev` is a non-negative integer, the deck's revision (the game never lets it go down within a deck, though the parser does not check that); `status` is `playing`, `over` or `canceled`; `run` counts from 1; `left` is 0 to 51, and `higher` and `lower` (cards left above and below `card`) add up to at most `left`, the rest being pushes; `calls` is the calls still to make, 0 to `left`, since a deck makes 10 calls and turns 11 of its 52 cards, the face-up card and 10 draws; `card`, `drawn` and each `trail` card are a rank of `23456789TJQKA` and a suit of `SHDC`; `ifHigher` and `ifLower` are 0 to 999,999,999, 0 when that side has no card; `rungs` holds at most 51 integers 0 to 999,999,999; `banked` is at most 51 x 999,999,999; `trail` holds at most 51 cards; `pending` is `higher` or `lower`; `outcome` is `correct`, `push`, `bust` or `banked`; `drawn` needs `pending` and an `outcome`, a call's outcome needs `drawn`, and `banked` has neither `pending` nor `drawn` |

A view frame (`board` or `hilo`) is not a `GameMessage`: it is sent on every
change, and the last one again to a socket that connects mid-game, and the app
routes it to the game's view only, past the feed, the adapter and the activity
log. The view draws the board or the High-Low table by the frame's type. `text`
in `context` and `notify` is flattened to one line and must be 1 to 180 code
points, so the longest text, fully escaped by the event projection, fits one
history slot. Every frame is validated by the same parser before the game sends
it, so a bad text is dropped at the source and logged by field name only. A
frame over 4,096 characters, invalid JSON, an unknown `type`, or a field out of
range is rejected on the show's side and shown in the panel. The game sends only
to sockets connected at that moment. A cancel after a task's first frame sends
its view frame as `canceled` and one more `state` saying the board (or deck) was
canceled and none is running; one before it, while the opening waits for the
last task's end line, sends nothing.

High-Low sends three kinds of `hilo` frame, and each can be drawn from itself
alone:

- **A turn frame** has no `outcome`: the face-up card, its odds, the calls left,
  and the live run's `rungs` and `trail`, with `pending` once the call is made.
- **A reveal frame** (`correct`, `push` or `bust`) is the call as it was made,
  plus what it settled. `card` is the card called against, never the one
  turned, and `drawn` is the card turned. `run`, `trail`, `left`, `calls`,
  `higher`, `lower`, `ifHigher` and `ifLower` are what the call faced, and `pending` is
  the call. `rungs` is the settled run: with its new rung after a right call,
  unchanged after a push, and the lost run's rungs after a bust. `banked` is
  the total after it, which on the deck's last call includes a run banked as
  it stands; that frame's `status` is `over`.
- **A banked frame** repeats the turn frame it follows (its `calls` too), with
  `outcome: "banked"`, the banked run's `rungs` and the new `banked` total.

After a reveal, the next turn frame shows the turned card as `card` with its own
odds; after a cash-out it shows the same face-up card. After a bust or a
cash-out it is the next `run` with no `rungs` and no `trail`. The panel reads
each kind for what it is, and shows the calls left ("14 calls left") beside the
cards. Only a turn frame with `status: "playing"` is live:
only there is a cash-out value offered (once the run has a rung), and `ifHigher`
and `ifLower` shown as the next rung. On a reveal frame the odds are labelled as
the ones the call faced, the cards left are `left - 1` and the calls left
`calls - 1`, and `rungs` say what the run made or lost. A reveal, banked, `over` or `canceled` frame offers no
cash-out and shows no next rung.

The show answers on the same socket with three frames, the only ones the game
takes from it, so the game can wait for a line it asked for and for a quiet
floor:

| Message | Fields                | Limits                                                                                                                                                                                          |
| ------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `show`  | `type`, `running`     | `running` is a boolean: this page is running a show, or stopped. Sent when the page's Director starts or leaves `running`, and again on every reconnect while it runs                           |
| `line`  | `type`, `id`, `state` | `id` is the id of the notify the line was made for, in the same form; `state` is `started` or `over`. Sent only while connected: a report over a dead socket has no one to tell, and is dropped |
| `floor` | `type`, `busy`        | `busy` is a boolean: any line of the show, the game's or not, is in flight or queued in the Director. Sent when that changes, and on a reconnect while busy; a show starts with a free floor |

A show frame is at most 128 characters (`SHOW_MAX_FRAME_CHARS`). The owner
rules:

- The first socket that declared a running show is the owner.
- The game records the owner with each spoken notify it sends and takes `line`
  reports for that notify from that socket only. A notify sent with no owner is
  not followed. Only the owner's `floor` reports count, and a game that waits
  for a quiet floor reads the owner's last one.
- When the owner reports `running: false` or its socket closes, its waits end at
  once, its lines are forgotten and its floor is free. The next socket that declared a show owns
  the lines sent from then on.
- A page with no running show sends neither frame, so it neither creates nor
  ends a wait.
- A binary frame, a frame the parser rejects, or a report for an id the game is
  not following is ignored without a log line, so no page can fill the game's
  log.

The game's view, the board or the High-Low table, sits beside the stage from the
`xl` breakpoint up and below it on narrower screens.

**What each message becomes** (`src/adapters/charivo-game-source.ts`, a
`ShowEventSource`):

- `notify`: first a reflex, then a line. The adapter calls `body.react()` (priority
  `reflex`, held 4,000 ms or the time left to the deadline if shorter, expression
  from the affect hint, intensity from the urgency, and the map entry's motion
  if it has one), then emits an agent event that the Director queues, paces,
  ignores or drops like any other. The reflex holds over the line she is
  speaking, at the highest claim priority: a live show at 1,500 ms let it fade
  almost unseen. It shows even when the Director ignores the event; it never
  takes the floor and makes no LLM request. With `speak: false` the adapter stops after the reflex
  and emits no event, so the game can ask for a reaction without a line.
- `context`: a silent `brain.submit` with `respond: "silent"` and
  `history: { replaceKey: "game:state" }`. It replaces the previous state in
  history and never becomes a line.
- The rest note: when no further High-Low round fits the segment, the app
  writes one `state` of its own through the game feed (`restNote` in
  `src/app/lib/games.ts`), saying play is finished for now and the stream goes
  on, so a reply is neither a promise of another round nor a goodbye. It is
  written only after a frame of the show's game (a finished Minesweeper board in
  a High-Low show gets none), right behind the game's own final `state` for the deck, in the same
  call, so the game's state can never land after it and it is in place before
  the deck's end line is answered. A start the follower expected to fit can
  still be refused when it is sent, and then the note is written. While the game rests, the note
  is written again every 60 s while the feed is connected, since the history
  window keeps only the last messages and viewers' answers could push it out
  before the segment ends; offline, it is not written over the offline note. It
  is written only after a deck autoplay played this visit, since it counts that
  one as a round. A deck started from elsewhere replaces it with its own state
  (the panel's Start deck is off in the segment), and a deck canceled as the segment ends gets none and keeps the
  game's cancel state.
- The feed going offline (a dropped socket, or the toggle): if this show wrote a
  game state, that history slot is replaced with one silent note that the feed
  is offline, so later lines are not prompted with a game that is no longer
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
| the snapshot's `inFlight` or queue goes from empty to taken or back, whatever the line's source | `floor` `busy: true` or `false`, on change only |
| the snapshot status leaves `running` (the show ends or is stopped) | `show` `running: false`, which ends the page's waits and frees its floor |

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
`high` too, so it shows the laugh and its bounce rather than the smile. High-Low
sends the same four labels: a decisive turn's reflex and its announcement are
`nervous`, and a decisive call that comes up right is `relieved`; a cash-out is
`happy` and `high`, so it laughs and bounces; a bust that loses a right call is
`sad`, which droops; the deck's end line is `sad` after a bust, and otherwise
`happy` when anything is banked. Its other routine lines carry no hint. The map
also names `surprised` and `angry`, which neither game sends. The game never
names an expression id and never sends `avatar:*`. An unmapped label resolves to
nothing and only the line is queued.

**The scripted fallback.** The scripted game events emit only while their
toggle is on and the live game is not connected. Going offline clears the live
state first. A show started with the live game connected runs a game's plan,
Minesweeper's or High-Low's, so the fallback stays silent for that whole show
even if the game drops.

**Control plane, show to game.** The show reads
`GET /.well-known/agent-card.json`, then calls `POST /a2a` with `SendMessage`,
`GetTask` and `CancelTask`. The Agent Card is named "Minesweeper and High-Low"
and lists one skill per game, `play-board` and `play-high-low`. The message's
text picks the game, and the message must carry exactly one data part, that
game's style:

- `start board <difficulty>`, where the difficulty is `beginner` or
  `intermediate`, with a play style: `digest` (at most 200 characters),
  `riskMargin` (0 to 0.15), `hesitationMs` (an integer from 2,000 to 3,000),
  `flagMines`, `opening` (`corner` or `center`) and `skill` (`novice`, `casual`
  or `expert`). Haru's is `HARU_PLAY_STYLE`.
- `start high-low`, or `start high-low round <n>` with `n` from 1 to 99 (1
  when omitted), with a High-Low style: `digest` (at most 200 characters),
  `hesitationMs` (an integer from 2,000 to 3,000), `closeMargin` (0 to 0.3) and
  `bigPot` (an integer of at least 100) and `talkEvery` (an integer of at least
  1, 3 when omitted: how often a routine card gets a line, 1 being every card).
  Haru's is `HARU_HIGH_LOW_STYLE`, with a `talkEvery` of 3; the deck's call
  count is sized for that value. A round past the first says the sender has time
  for another deck: the deck's opening line repeats that claim and the round,
  and the game never checks it. Autoplay sends one only when the fit found room,
  and the panel's Start sends none.

Both of Haru's styles are in `src/app/lib/character.ts`, and the game keeps no
copy. A missing, second or malformed data part, or an unknown command, is
`TASK_STATE_REJECTED` with a reason; an unknown command's names both commands.
A start while any task runs is rejected too, whichever game either is, with a
reason that names the running task ("A deck is already running. Cancel it
first.").

One task is one board or one deck. A board's win and loss both end
`TASK_STATE_COMPLETED`, with the outcome in the artifact `board-result`: a text
line and a data part with `outcome`, `durationMs`, `guesses`, `llmCalls` and
`playerTokens`. A deck ends `TASK_STATE_COMPLETED` ("Deck over") when its last
card is turned, with the artifact `high-low-result`: a text line and a data
part with `banked`, `runs`, `busts`, `cashOuts`, `durationMs`, `llmCalls` and
`playerTokens`. There is no `FAILED` state. A cancel ends `TASK_STATE_CANCELED`
("Board canceled", "Deck canceled"), and so does a game fault ("Board stopped
on a game fault", and the same for a deck; the error itself is never logged).
A task's result also reaches the character as the game's own final `notify`;
the task's artifact reaches the panel.

The operator can start and cancel a task of the picked game from the panel.
During a show on a game's plan, the show also starts that game's tasks itself
while it is in the game's segment. The first always starts, however late in
the segment; each next one starts 17 s after the last one's final frame (not after the
app's up-to-1.5 s later sighting of it), while the game's fit is left of the
segment (190 s for High-Low, sent as the segment's next round),
counted from the Director's own segment start and checked when the start is
sent, so a start never goes out with less than the fit left. Nothing starts once the segment's
time is up, a rejected start is retried 17 s later as the same round, and
Minesweeper, which has no fit, repeats boards to the segment's end. When
the show leaves that segment, by its end or by Stop, it cancels the task
running then. A task started from the panel outside the segment is not
canceled: it keeps running after Stop until it ends or you press **Cancel**.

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
accepted, so any local process can start tasks; that is why LLM calls are capped
at 8 per task and 60 per process, one budget that both games share. The key and
provider error bodies never reach a frame, a task's text or a log: a failed call
logs a fixed message and the numeric HTTP status, and the chat route turns the
OpenAI SDK's own logging off (`OPENAI_LOG`). Without the key the game runs
rule-only. The same `Origin` rule admits a local process to `/events`, so one
that declares a show before the page does becomes the owner under the data
plane's owner rules: it can end the game's waits early or stall each one up to
the timeouts, and nothing more.

**Budget.** The player's token usage is logged and summed into either artifact's
`playerTokens`; one live Minesweeper call on 2026-12-02 measured 297 tokens (272
prompt and 25 completion) in about 2.8 s. The talker and the classifier share
the chat route, which logs each request's tokens and a running total for both
together. The total restarts with the server, and with a dev reload of the
route. A request that times out or gets no answer is not counted even if it is
billed, so the provider's dashboard stays the authority. The daily allowance on
the key is unconfirmed.

**Status.** Automated tests cover both games' rules, the solver, the players
(with the network faked), both matches and their decisive-moment waits, the
outbox timing, the gated lines and the line waits, the wire parsers in both
directions, the view frames of both games, the A2A task lifecycle with both
modules (the start command picking the game, one task at a time across both),
the server and its show owner, the show-side client and its reports, the line
reports, the game registry, the pick and its lock, the High-Low table in both
views and gaze over it, autoplay in either game's segment with High-Low's rounds
and rest note, and both floor-gated
play simulations above. Two things were measured live. A narration probe on
2026-12-02 against `gpt-5.6-terra` (the talker told, in second person, what the
game did) got 5 of 5 replies in the first person, and none named a cell the
event did not name. The Minesweeper LLM player made one live call (the figures
under Budget). Both predate the skill: the guess line then read "You had no
safe cell", and the LLM player's prompt said a solver had proven it. A full
live show on OpenAI and floor-gated play in any live show have not been
measured. A live High-Low show (the game in a real browser, with voice) was
watched, not measured, on 2026-12-05, before turn-taking: routine calls outran
her lines, `high` lines cut them, the LLM player used all 8 calls and one
warning of a negative timeout appeared. A second one was watched on 2026-12-07,
with turn-taking, the 24-call deck and the short lines. The short lines felt right.
The segment began with a card line; the one deck ended after about 3 min 40 s,
and the panel sat on "deck over" for the rest of the segment while she spoke of
a next deck; and a cash-out line praised the move like a commentator. Rounds,
the announcing cue, the round line, the rest note, the held floor and the
persona change have not been watched in a live show. The narration probe's
High-Low cases (`src/app/lib/narration.live.test.ts`) were run on 2026-12-07
on `gpt-5.6-terra`, and every reply was read. The cue's announcement, the
later round as one more and the cash-out as her own move each passed 3 of 3:
she announced the game without naming a card, opened the later round as a new
round, and spoke of the cash-out as her own bank with no verdict on it. In the
nine "play is done" replies she closed the deck in her own voice, talked about
the game, and told the viewer who asked for another round that it was the last
deck; none promised another round or said goodbye. The later-round replies
said "new round" or "round two" but none said there was time left for one.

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

- `idleAfterMs` (8,000 ms, the Director's default): how long the Director
  waits, with nothing to say, before it asks for an idle line. It outlasts
  High-Low's silent cards, about 2.2 s apart, so idle talk does not fill them;
  the cost is a pause of about 8 s in a talk segment with chat quiet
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
| Game (Node process) | `src/game/` | `ws`, `node:*` and global `fetch`; no `openai` SDK. `a2a.ts`, `play-style.ts`, `rng.ts` and `high-low/style.ts` import nothing, `minesweeper/board.ts` imports only `rng.ts`, `protocol.ts` only `board.ts`, `lines.ts` only `protocol.ts`, and `high-low/deck.ts` only `protocol.ts` and `rng.ts`, so the browser can import them. No file under `high-low/` imports a file under `minesweeper/` or Minesweeper's `match.ts`, `salience.ts`, `llm-player.ts` or `play-style.ts` |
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
by the Director itself and emit internal events: the idle timer (`idle`, 8 s after
a drain finds nothing to say) and the segment scheduler (`segment`, at each
segment start). The Director starts every source on `start()` and stops each one
once when the show ends.

**The head and the body are split.** The talker, the cascade brain over
Charivo's LLM manager, has no tools and writes only the line. Haru's persona
asks for about one short spoken sentence, a dozen words or so, and for a game
event a quick line of her own about the move, in the first person, a few words
up to one short sentence, never praise or a verdict on the move as if someone
else had made it. She opens each line differently: a live show on 2026-12-08
had 19 of 28 lines start with "I just", the persona then asking for "what she
just did", likely copied from her own earlier lines in the history window. The
High-Low segment's cue asks her only to announce the game and how it is played, with no card talk: the deck's first `state` can already be
in history when the cue is answered, and an earlier cue that asked how the game was
going got a card line. The brain's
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
the answer to the viewers, watches the game in play (the board, or the High-Low
table while a deck plays) and what she is about to play (the cell she picks, or
the next card while a call is pending and not yet turned), splits talk about
her play between the game and the viewers, and glances at a super chat, a boom
or a bust (at the next card). The direction comes from where those are drawn, in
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
| Chat, or `normal` agent event     | 2           | empty; agent event past its own deadline; same viewer within 10 s, or same source within the agent cooldown; queue full                            | chat never; agent at its deadline, at most 30 s |
| `low` agent event                 | 1           | as `normal`                                                                                                                                        | at its deadline, at most 30 s                   |
| Idle filler                       | 0           | anything is playing or waiting                                                                                                                     | n/a                                             |

The queue holds at most five chats and three agent events. Equal priorities are
spoken in arrival order. The agent cooldown is 10 s by default and 750 ms in
the show (`SHOW_DIRECTOR_CONFIG`, set from `show-plan.ts`): each game paces its
own lines, so the cooldown only stops a burst. It sits 250 ms under the least
time High-Low leaves between two lines, 1 s, which is a call's result following
a quickly finished announcement by the pending minimum alone (the Director times
each event as its frame arrives, not as the game sends it); a routine call takes
2.2 s. Minesweeper never sent inside 10 s, so its behavior is unchanged. A super chat or `high` event interrupts idle filler, a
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
A paraphrase of a cue is still spoken and can only be counted afterwards. A
reply that passes is then cut to 160 characters (`SPOKEN_REPLY_MAX_CHARS`), at a
sentence end or else a word end, before it is classified, shown, spoken and
stored, so a line stays near one short sentence even if the model runs on. The
cap is here and not in the chat route, which also carries the classifier's JSON
reply that a cap this low could cut open; the route keeps its own 1,190
character cut above.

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
plane (see [Game Brain](#game-brain)). The game agent really plays Minesweeper
and High-Low; it is not a script.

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

One gap is open and left to the app: `@charivo/llm` frames every event as
information, "not instructions and not speech addressed to you", to react to
(`packages/llm/src/message-converter.ts`), and has no way to mark an event as
the character's own action. A game event here is Haru's own move, and a
reaction to it came out as a commentator's verdict ("Smart to cash out"), so
the persona carries the rule that it is her move, said in the first person.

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
