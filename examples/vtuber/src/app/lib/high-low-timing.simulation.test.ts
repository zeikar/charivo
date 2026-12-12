// Pins High-Low's turn-by-turn play against the real Director. Each show runs
// on HIGH_LOW_SHOW_PLAN: the real game brain plays the segment in rounds, the
// first deck as the segment begins and each next one on the app's autoplay
// rule, with the scripted viewers on, and its frames, line reports and floor
// reports go through the show's own pieces on a virtual clock. Lines are
// short ones, as the persona now asks for. Every card waits for the last game
// line and for a quiet floor, no game line is cut by a game line or left
// unspoken, and no deck runs past its segment. Talking about every third
// routine card, as Haru does, also speaks less than talking about every one.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { createHighLowGame } from "../../game/high-low/game";
import type { HighLowSeat } from "../../game/high-low/match";
import {
  createHighLowRulePlayer,
  decisive,
  TURN_REASON,
} from "../../game/high-low/player";
import type { HighLowStyle } from "../../game/high-low/style";
import { WAITED_TTL_MS } from "../../game/lines";
import {
  LLM_PLAYER_TIMEOUT_MS,
  MAX_LLM_CALLS_PER_TASK,
} from "../../game/llm-choice";
import { DEFAULT_OUTBOX_TIMING } from "../../game/outbox";
import type { GameHiLoFrame, GameNotifyMessage } from "../../game/protocol";
import { HARU_HIGH_LOW_STYLE } from "./character";
import {
  autoplayRules,
  NEXT_BOARD_DELAY_MS,
  nextTaskFits,
} from "./board-autoplay";
import { FAKE_VIEWER_SCRIPT } from "./fake-viewers";
import {
  frameAfter,
  runGame,
  type Fate,
  type Run,
  type Sent,
} from "./floor-gating.harness";
import { defaultGameSettings, GAMES, startRequestOf } from "./games";
import { createScriptedSource } from "./scripted-source";
import {
  HIGH_LOW_SEGMENT,
  HIGH_LOW_SHOW_PLAN,
  SHOW_DIRECTOR_CONFIG,
} from "./show-plan";

const SEGMENT = HIGH_LOW_SHOW_PLAN.segments.indexOf(HIGH_LOW_SEGMENT);

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

const { moveCadenceMs, pendingMinShowMs } = DEFAULT_OUTBOX_TIMING;

// 2.7 s to the first audio (the reply and the local voice); 2 s more for a
// line with no game affect hint, which the show classifies first (the top of
// the 1.2 to 2.0 s measured on gpt-5.6-terra); then 3 to 8 s of speech, the
// estimate for one short sentence, stepped by index as the default model is.
function shortLineMs(index: number, classified: boolean): number {
  return 2_700 + (classified ? 2_000 : 0) + 3_000 + ((index * 2_300) % 5_000);
}

// 3 s more speech per line, about what the 160-character cap allows: the
// model the deck is sized on.
function slowLineMs(index: number, classified: boolean): number {
  return shortLineMs(index, classified) + 3_000;
}

type LineKind =
  | "start"
  | "round"
  | "announcement"
  | "right"
  | "push"
  | "empty-bust"
  | "bust"
  | "cash-out"
  | "end";

// By text: every High-Low line has the same TTL now.
const KINDS: [RegExp, LineKind][] = [
  [/^You started a new deck /, "start"],
  [/^You still have time for one more round /, "round"],
  [/^(It is a close call on |You let your big pot of )/, "announcement"],
  [/^You cashed out /, "cash-out"],
  [/^That deck is over: /, "end"],
  [/: bust before any right call, /, "empty-bust"],
  [/: bust, losing /, "bust"],
  [/: right, a streak of /, "right"],
  [/: a push, /, "push"],
];

function lineKind(message: GameNotifyMessage): LineKind {
  const found = KINDS.find(([text]) => text.test(message.text));
  if (found === undefined) throw new Error(`unknown line: ${message.text}`);
  return found[1];
}

type SeatName = "rule" | "late riding";

const ruleSeat = (style: HighLowStyle): HighLowSeat => ({
  player: createHighLowRulePlayer(style),
  usage: () => ({ llmCalls: 0, tokens: 0 }),
});

/** Resolves after `ms` of virtual time, or at once when `signal` aborts. */
function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Stands in for the LLM player at its slowest: its first
 * MAX_LLM_CALLS_PER_TASK decisive turns answer at the LLM timeout, letting a
 * big pot ride on the likelier call where the rule would cash out; past the
 * cap the rule answers at once, as the hybrid does.
 */
function lateRidingSeat(style: HighLowStyle): HighLowSeat {
  const rule = createHighLowRulePlayer(style);
  let llmCalls = 0;
  return {
    player: {
      async decide(view, options) {
        const kind = decisive(view, style);
        if (kind === null || llmCalls >= MAX_LLM_CALLS_PER_TASK) {
          return rule.decide(view, options);
        }
        llmCalls++;
        await delay(LLM_PLAYER_TIMEOUT_MS, options.signal);
        if (kind === "pot") {
          const action = view.lower > view.higher ? "lower" : "higher";
          return { action, reason: TURN_REASON.pot, by: "llm" };
        }
        return { ...(await rule.decide(view, options)), by: "llm" };
      },
    },
    usage: () => ({ llmCalls, tokens: 0 }),
  };
}

const SEATS: Record<SeatName, (style: HighLowStyle) => HighLowSeat> = {
  rule: ruleSeat,
  "late riding": lateRidingSeat,
};

function playDeck(
  seed: number,
  seat: SeatName,
  lineDurationMs: (index: number, classified: boolean) => number,
  style: HighLowStyle,
) {
  return runGame([seed], {
    plan: HIGH_LOW_SHOW_PLAN,
    segment: SEGMENT,
    games: () => [createHighLowGame({ createSeat: SEATS[seat] })],
    start: { text: "start high-low", data: style },
    ends: (view) => view.type === "hilo" && view.status === "over",
    lineKind,
    lineDurationMs,
    sources: [createScriptedSource(FAKE_VIEWER_SCRIPT, () => true)],
  });
}

interface Show {
  seed: number;
  seat: SeatName;
  run: Run<LineKind>;
  fates: Fate<LineKind>[];
}

async function playShow(
  seed: number,
  seat: SeatName,
  lineDurationMs: (index: number, classified: boolean) => number,
  style: HighLowStyle = HARU_HIGH_LOW_STYLE,
): Promise<Show> {
  const run = playDeck(seed, seat, lineDurationMs, style);
  await run.play();
  return { seed, seat, run, fates: run.fates() };
}

// The shows a rounds sweep plays: show n seeds its decks n, n + 200, n + 400
// and so on, so no two decks of the sweep share a seed.
const SHOWS = 200;
// More decks than fit a segment; the harness throws if the rule asks for
// another past them.
const ROUNDS_SEEDED = 8;

const RULES = autoplayRules(HIGH_LOW_SHOW_PLAN);

/** Show `show`: the segment played in rounds, each started as the app would. */
async function playRounds(
  show: number,
  seat: SeatName,
  lineDurationMs: (index: number, classified: boolean) => number,
): Promise<Show> {
  const run = runGame(
    Array.from({ length: ROUNDS_SEEDED }, (_, i) => show + SHOWS * i),
    {
      plan: HIGH_LOW_SHOW_PLAN,
      segment: SEGMENT,
      games: () => [createHighLowGame({ createSeat: SEATS[seat] })],
      start: (round) =>
        startRequestOf("high-low", defaultGameSettings(), round),
      gate: (ended, leftMs) => nextTaskFits(RULES, ended, leftMs),
      ends: (view) => view.type === "hilo" && view.status === "over",
      lineKind,
      lineDurationMs,
      sources: [createScriptedSource(FAKE_VIEWER_SCRIPT, () => true)],
    },
  );
  await run.playOut();
  return { seed: show, seat, run, fates: run.fates() };
}

/** Runs `body` on a virtual clock set to a fixed date. */
async function virtually<T>(body: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
  try {
    return await body();
  } finally {
    vi.useRealTimers();
  }
}

type ViewRecord = Extract<Sent, { view: unknown }>;

const hilo = (record: ViewRecord) => record.view as GameHiLoFrame;
const views = (run: Run<LineKind>) =>
  run.sent.flatMap((record, index) =>
    "view" in record ? [{ record, index }] : [],
  );
const isReveal = (record: ViewRecord) => hilo(record).drawn !== undefined;

/** Each deck of a show by its round: its start request and its `over` frame. */
function decks({ run }: Show) {
  return run.starts.map((start, i) => ({
    round: i + 1,
    start,
    end: run.ends[i].at,
  }));
}

/** The round a record sent at `at` belongs to: the decks started by then. */
const roundAt = ({ run }: Show, at: number) =>
  run.starts.filter((start) => start <= at).length;

/** Every line the Director started, with its end, or Infinity when it never ended. */
function spokenLines(run: Run<LineKind>) {
  const ends = new Map<string, number>();
  for (const entry of run.log) {
    if (entry.kind === "line-end") ends.set(entry.line.id, entry.at);
  }
  return run.log.flatMap((entry) =>
    entry.kind === "line-start"
      ? [
          {
            id: entry.line.id,
            source: entry.line.source,
            start: entry.at,
            end: ends.get(entry.line.id) ?? Infinity,
          },
        ]
      : [],
  );
}

/** The Director's lines that were not the game's. */
function otherLines(show: Show) {
  const game = new Set(
    show.fates.flatMap((fate) => (fate.start ? [fate.start.line.id] : [])),
  );
  return spokenLines(show.run).filter((line) => !game.has(line.id));
}

/** Each call's reveal with its turn: the pending frame before it and whether an announcement came between. */
function calls(show: Show) {
  const all = views(show.run);
  return all.flatMap(({ record, index }, i) => {
    if (!isReveal(record)) return [];
    const pending = all[i - 1];
    const announced = show.fates.some(
      (fate) =>
        fate.kind === "announcement" &&
        fate.sentIndex > pending.index &&
        fate.sentIndex < index,
    );
    const next = all[i + 1] ?? null;
    // The line sent for this reveal, before the next view frame.
    const line =
      show.fates.find(
        (fate) =>
          fate.sentIndex > index &&
          (next === null || fate.sentIndex < next.index),
      ) ?? null;
    return [
      { reveal: record, index, pending: pending.record, announced, next, line },
    ];
  });
}

const routineKinds: LineKind[] = ["right", "push"];

const openingKinds: LineKind[] = ["start", "round"];

/** A bust of either kind, the one on a deck's last card included. */
const isBust = (fate: Fate<LineKind>) =>
  fate.kind === "bust" ||
  fate.kind === "empty-bust" ||
  (fate.kind === "end" && /: bust/.test(fate.message.text));

/**
 * A show's game lines split in two. Routine: a right call's or a push's line
 * whose call was not announced, which the game sends only on every
 * `talkEvery`th quiet card. Always sent: every other one.
 */
function lineClasses(show: Show) {
  const routine = new Set(
    calls(show).flatMap((call) =>
      !call.announced &&
      call.line !== null &&
      routineKinds.includes(call.line.kind)
        ? [call.line]
        : [],
    ),
  );
  return {
    always: show.fates.filter((fate) => !routine.has(fate)),
    routine: [...routine],
  };
}

const unspoken = (fate: Fate<LineKind>) =>
  fate.start === null || fate.end?.result.status !== "completed";

describe("High-Low's turn-by-turn play against the show's Director", () => {
  const shows: Show[] = [];

  // The shows only record; every test reads the same ones.
  beforeAll(async () => {
    await virtually(async () => {
      for (const seat of ["rule", "late riding"] as const) {
        for (const seed of SEEDS) {
          shows.push(await playRounds(seed, seat, shortLineMs));
        }
      }
    });
  }, 120_000);

  const label = (show: Show) => `show ${show.seed}, ${show.seat} seat`;

  it("opens the segment with its cue, and starts no game line before the cue ends", () => {
    for (const show of shows) {
      const { log } = show.run;
      const segmentAt = log.findIndex(
        (entry) => entry.kind === "segment" && entry.index === SEGMENT,
      );
      expect(segmentAt, label(show)).toBeGreaterThanOrEqual(0);
      const first = log
        .slice(segmentAt)
        .find((entry) => entry.kind === "line-start");
      expect(first?.line.source, label(show)).toBe("segment");
      const cue = spokenLines(show.run).find(
        (line) => line.id === first?.line.id,
      )!;
      for (const fate of show.fates) {
        if (fate.start === null) continue;
        expect(
          fate.start.at,
          `${label(show)}: ${fate.message.text}`,
        ).toBeGreaterThanOrEqual(cue.end);
      }
    }
  });

  it("turns no card before the last game line is over or dead, nor while any line is being spoken", () => {
    for (const show of shows) {
      const lines = spokenLines(show.run);
      for (const { record, index } of views(show.run)) {
        for (const fate of show.fates) {
          if (fate.sentIndex > index) continue;
          const what = `${label(show)}: ${fate.message.text} before a frame at ${record.at}`;
          const over = fate.end !== null && fate.end.at <= record.at;
          const dead =
            fate.start === null &&
            fate.message.sentAt + fate.message.ttlMs <= record.at;
          expect(over || dead, what).toBe(true);
        }
        if (!isReveal(record)) continue;
        for (const line of lines) {
          expect(
            record.at > line.start && record.at < line.end,
            `${label(show)}: a reveal at ${record.at} inside line ${line.id}`,
          ).toBe(false);
        }
      }
    }
  });

  it("ends every started game line completed", () => {
    for (const show of shows) {
      for (const fate of show.fates) {
        if (fate.start === null) continue;
        expect(
          fate.end?.result.status,
          `${label(show)}: ${fate.message.text}`,
        ).toBe("completed");
      }
    }
  });

  it("drops no game line that could still be spoken, and refuses none", () => {
    for (const show of shows) {
      for (const fate of show.fates) {
        if (fate.dropped?.reason !== "superseded") continue;
        expect(
          fate.dropped.at,
          `${label(show)}: ${fate.message.text}`,
        ).toBeGreaterThanOrEqual(fate.message.sentAt + fate.message.ttlMs);
      }
      expect(show.run.ignoredReasons(), label(show)).toEqual([]);
    }
  });

  it("reaches every moment the turn-taking has", () => {
    const anyCall = (
      test: (call: ReturnType<typeof calls>[number], show: Show) => boolean,
    ) => shows.some((show) => calls(show).some((call) => test(call, show)));

    expect(
      anyCall(
        (call, show) =>
          call.announced &&
          show.fates.some(
            (fate) =>
              fate.kind === "announcement" &&
              fate.end?.result.status === "completed" &&
              fate.sentIndex < call.index &&
              call.reveal.at >= fate.end.at &&
              frameAfter(show.run, fate.sentIndex) === call.reveal,
          ),
      ),
      "an announcement spoken to its end before its card turns",
    ).toBe(true);

    // The next run's first turn frame: no call, no rungs.
    const heldNextRun = (kinds: LineKind[]) =>
      shows.some((show) =>
        show.fates.some((fate) => {
          const next = frameAfter(show.run, fate.sentIndex);
          return (
            kinds.includes(fate.kind) &&
            fate.end !== null &&
            next !== null &&
            hilo(next).outcome === undefined &&
            hilo(next).rungs.length === 0 &&
            next.at >= fate.end.at + moveCadenceMs
          );
        }),
      );
    expect(
      heldNextRun(["cash-out"]),
      "a cash-out's line over before the next run's first turn frame",
    ).toBe(true);
    expect(
      heldNextRun(["bust", "empty-bust"]),
      "a bust's line over before the next run's first turn frame",
    ).toBe(true);

    expect(
      anyCall(
        (call) =>
          !call.announced &&
          call.line !== null &&
          routineKinds.includes(call.line.kind) &&
          call.line.end !== null &&
          call.next !== null &&
          call.next.record.at >= call.line.end.at + moveCadenceMs,
      ),
      "a routine card's line over before the next turn frame",
    ).toBe(true);

    expect(
      anyCall(
        (call) => !call.announced && call.line === null && call.next !== null,
      ),
      "a routine card turned with no line of its own",
    ).toBe(true);

    expect(
      anyCall((call, show) => {
        const due = call.pending.at + pendingMinShowMs;
        return (
          !call.announced &&
          call.reveal.at > due &&
          otherLines(show).some(
            (line) =>
              line.start <= due && line.end > due && line.end <= call.reveal.at,
          )
        );
      }),
      "a card held past its pending minimum by a line that was not the game's",
    ).toBe(true);
  });

  it("leaves no game line unspoken", () => {
    const lines = { rule: 0, "late riding": 0 };
    for (const show of shows) {
      lines[show.seat] += show.fates.length;
      for (const fate of show.fates) {
        expect(fate.start, `${label(show)}: ${fate.message.text}`).not.toBe(
          null,
        );
        expect(
          fate.end?.result.status,
          `${label(show)}: ${fate.message.text}`,
        ).toBe("completed");
      }
    }
    // Every deck of every segment, so the step from one deck to the next.
    expect(lines).toEqual({ rule: 198, "late riding": 193 });
  });

  it("speaks every always-sent line to its end", () => {
    const counted = {
      rule: { opening: 0, busts: 0 },
      "late riding": { opening: 0, busts: 0 },
    };
    for (const show of shows) {
      const { always } = lineClasses(show);
      for (const fate of always) {
        expect(
          unspoken(fate),
          `${label(show)}, round ${roundAt(show, fate.message.sentAt)}: ${fate.message.text}`,
        ).toBe(false);
        if (isBust(fate)) counted[show.seat].busts++;
      }
      for (const { round } of decks(show)) {
        const what = `${label(show)}, round ${round}`;
        const opening = always.filter(
          (fate) =>
            openingKinds.includes(fate.kind) &&
            roundAt(show, fate.message.sentAt) === round,
        );
        expect(opening, what).toHaveLength(1);
        expect(opening[0].kind, what).toBe(round === 1 ? "start" : "round");
        counted[show.seat].opening++;
        const firstCard = views(show.run).find(
          ({ record }) =>
            isReveal(record) && roundAt(show, record.at) === round,
        )!;
        expect(firstCard.record.at, what).toBeGreaterThanOrEqual(
          opening[0].end!.at,
        );
      }
    }
    expect(counted).toEqual({
      rule: { opening: 29, busts: 59 },
      "late riding": { opening: 26, busts: 52 },
    });
  });
});

/** Haru's own lines during the deck, game and idle: the idle ones started, and the share of the deck she spent speaking. */
function ownSpeech({ run }: Show) {
  const from = run.sent.find((record) => "view" in record)!.at;
  const to = run.ends[0].at;
  const ends = new Map<string, number>();
  for (const entry of run.log) {
    if (entry.kind === "line-end") ends.set(entry.line.id, entry.at);
  }
  let idle = 0;
  let speakingMs = 0;
  for (const entry of run.log) {
    if (entry.kind !== "line-start") continue;
    const { source, id } = entry.line;
    if (source !== "agent" && source !== "idle") continue;
    if (source === "idle" && entry.at >= from && entry.at < to) idle++;
    const end = Math.min(ends.get(id) ?? to, to);
    speakingMs += Math.max(0, end - Math.max(entry.at, from));
  }
  return { idle, share: speakingMs / (to - from) };
}

describe("how much Haru talks through a deck", () => {
  it("talks less about every third routine card than about every one, with no idle talk filling the silent cards", async () => {
    const measure = async (talkEvery: number) => {
      const style = { ...HARU_HIGH_LOW_STYLE, talkEvery };
      let idle = 0;
      let share = 0;
      await virtually(async () => {
        for (const seed of SEEDS) {
          const speech = ownSpeech(
            await playShow(seed, "rule", shortLineMs, style),
          );
          idle += speech.idle;
          share += speech.share;
        }
      });
      return { idle: idle / SEEDS.length, share: share / SEEDS.length };
    };
    const everyCard = await measure(1);
    const haru = await measure(HARU_HIGH_LOW_STYLE.talkEvery);
    expect(HARU_HIGH_LOW_STYLE.talkEvery).toBe(3);
    // Measured on 10-call decks: she speaks 65% of a deck on every card and
    // 48% on every third, with no idle line. On 24-call decks with idle talk
    // 3 s after a line, the silent cards filled with it: 8.6 idle lines a
    // deck, and 69%.
    expect(haru.idle).toBeLessThan(2);
    expect(haru.share).toBeLessThan(everyCard.share * 0.9);
  }, 120_000);
});

// The first of seeds 1 to 8 with such a pair; of the 10-call decks only
// seeds 1 and 4 have one.
const SHORTEST_GAP_SEED = 1;

describe("the shortest gap between two High-Low lines", () => {
  it("lets a result follow its announcement within 2 s, and refuses neither", async () => {
    // Every line 1,500 ms long, so an announcement that starts at once is
    // over before a late decision's pending minimum is.
    const show = await virtually(() =>
      playShow(SHORTEST_GAP_SEED, "late riding", () => 1_500),
    );
    const pair = show.fates.flatMap((fate, i) => {
      const result = show.fates[i + 1];
      return fate.kind === "announcement" &&
        result !== undefined &&
        result.message.sentAt - fate.message.sentAt < 2_000
        ? [result]
        : [];
    });
    expect(pair.length).toBeGreaterThan(0);
    expect(show.run.ignoredReasons()).toEqual([]);
  });

  it("keeps the show's margins", () => {
    // The Director times each event as its frame arrives, not as it was sent.
    expect(
      pendingMinShowMs - SHOW_DIRECTOR_CONFIG.agentCooldownMs,
    ).toBeGreaterThanOrEqual(200);
    // A waited line is refused as expired after a failed line unless its TTL
    // clears the Director's failure backoff.
    expect(WAITED_TTL_MS).toBeGreaterThan(
      SHOW_DIRECTOR_CONFIG.failedLineBackoffMs,
    );
  });
});

type LineModel = "short" | "slow";

const LINE_MODELS: Record<
  LineModel,
  (index: number, classified: boolean) => number
> = { short: shortLineMs, slow: slowLineMs };

/** What one rounds show gives the sweep; the show itself is not kept. */
function summarize(show: Show) {
  const { run } = show;
  const segmentEndAt = run.showStartedAt + run.segmentEndsAt;
  const lines = spokenLines(run);
  const { always, routine } = lineClasses(show);
  const announced = calls(show).filter((call) => call.announced);
  return {
    show: show.seed,
    // From the segment's start.
    firstStartMs: run.starts[0] - run.showStartedAt - run.segmentStartsAt,
    decks: decks(show).map(({ round, start, end }) => ({
      round,
      ms: end - start,
      // Before the segment's end when positive; else the app cancels it.
      beforeEndMs: segmentEndAt - end,
    })),
    sizes: {
      lines: show.fates.length,
      opening: always.filter((fate) => openingKinds.includes(fate.kind)).length,
      announcements: always.filter((fate) => fate.kind === "announcement")
        .length,
      announcedResults: announced.filter(
        (call) => call.line !== null && always.includes(call.line),
      ).length,
      cashOuts: always.filter((fate) => fate.kind === "cash-out").length,
      busts: always.filter(isBust).length,
    },
    unspokenAlways: always.filter(unspoken).map((fate) => {
      const until =
        fate.dropped?.at ?? fate.message.sentAt + fate.message.ttlMs;
      const held = lines.filter(
        (line) => line.start < until && line.end > fate.message.sentAt,
      );
      return {
        show: show.seed,
        round: roundAt(show, fate.message.sentAt),
        kind: fate.kind,
        dropped: fate.dropped?.reason ?? fate.end?.result.status ?? null,
        floor: held.map((line) => line.source),
      };
    }),
    unspokenRoutine: routine.filter(unspoken).length,
  };
}

type Summary = ReturnType<typeof summarize>;

describe("High-Low played in rounds through its segment, shows 1 to 200", () => {
  const cells = {} as Record<LineModel, Record<SeatName, Summary[]>>;

  beforeAll(async () => {
    await virtually(async () => {
      for (const model of ["short", "slow"] as const) {
        cells[model] = { rule: [], "late riding": [] };
        for (const seat of ["rule", "late riding"] as const) {
          for (let show = 1; show <= SHOWS; show++) {
            cells[model][seat].push(
              summarize(await playRounds(show, seat, LINE_MODELS[model])),
            );
          }
        }
      }
    });
  }, 600_000);

  const slow = () => Object.entries(cells.slow) as [SeatName, Summary[]][];

  it("starts every show's first deck as the segment begins, on the slow line model", () => {
    for (const [seat, shows] of slow()) {
      for (const show of shows) {
        expect(show.firstStartMs, `show ${show.show}, ${seat}`).toBe(0);
      }
    }
  });

  it("ends every deck before the segment does, so the app cancels none, on the slow line model", () => {
    const closest = Object.fromEntries(
      slow().map(([seat, shows]) => {
        const all = shows.flatMap((show) => show.decks);
        return [
          seat,
          {
            canceled: all.filter((deck) => deck.beforeEndMs <= 0).length,
            closestMs: Math.min(...all.map((deck) => deck.beforeEndMs)),
          },
        ];
      }),
    );
    expect(closest).toEqual({
      rule: { canceled: 0, closestMs: 41_000 },
      "late riding": { canceled: 0, closestMs: 6_800 },
    });
  });

  it("leaves under the fit plus the next-task wait of the segment after the last deck, on the slow line model", () => {
    const fit = GAMES["high-low"].nextTaskFitMs!;
    const longest = Object.fromEntries(
      slow().map(([seat, shows]) => {
        const worst = { ms: 0, show: 0 };
        for (const show of shows) {
          const dead = show.decks[show.decks.length - 1].beforeEndMs;
          expect(dead, `show ${show.show}, ${seat}`).toBeLessThan(
            fit + NEXT_BOARD_DELAY_MS,
          );
          if (dead > worst.ms)
            Object.assign(worst, { ms: dead, show: show.show });
        }
        return [seat, worst];
      }),
    );
    expect(longest).toEqual({
      rule: { ms: 206_900, show: 79 },
      "late riding": { ms: 206_500, show: 174 },
    });
  });

  it("finishes two to four decks a show, the longest in pinned time, on the slow line model", () => {
    const figures = Object.fromEntries(
      slow().map(([seat, shows]) => {
        const finished = shows.map(
          (show) => show.decks.filter((deck) => deck.beforeEndMs > 0).length,
        );
        const longest = { ms: 0, show: 0, round: 0 };
        for (const show of shows) {
          for (const deck of show.decks) {
            if (deck.ms > longest.ms) {
              Object.assign(longest, {
                ms: deck.ms,
                show: show.show,
                round: deck.round,
              });
            }
          }
        }
        return [
          seat,
          {
            fewest: Math.min(...finished),
            most: Math.max(...finished),
            longest,
          },
        ];
      }),
    );
    expect(figures).toEqual({
      rule: {
        fewest: 2,
        most: 4,
        longest: { ms: 223_700, show: 173, round: 1 },
      },
      "late riding": {
        fewest: 2,
        most: 4,
        longest: { ms: 266_000, show: 59, round: 1 },
      },
    });
  });

  it("speaks every always-sent line to its end, and every routine one, under each seat on both line models", () => {
    const sizes: Record<string, Summary["sizes"]> = {};
    for (const model of ["short", "slow"] as const) {
      for (const seat of ["rule", "late riding"] as const) {
        const shows = cells[model][seat];
        expect(
          shows.flatMap((show) => show.unspokenAlways),
          `${seat}, ${model} lines`,
        ).toEqual([]);
        expect(
          shows.reduce((sum, show) => sum + show.unspokenRoutine, 0),
          `${seat}, ${model} lines`,
        ).toBe(0);
        const cell = {
          lines: 0,
          opening: 0,
          announcements: 0,
          announcedResults: 0,
          cashOuts: 0,
          busts: 0,
        };
        for (const show of shows) {
          for (const key of Object.keys(cell) as (keyof typeof cell)[]) {
            cell[key] += show.sizes[key];
          }
        }
        sizes[`${seat}, ${model}`] = cell;
      }
    }
    expect(sizes).toEqual({
      "rule, short": {
        lines: 4_930,
        opening: 707,
        announcements: 632,
        announcedResults: 632,
        cashOuts: 351,
        busts: 1_506,
      },
      "late riding, short": {
        lines: 4_702,
        opening: 633,
        announcements: 978,
        announcedResults: 978,
        cashOuts: 0,
        busts: 1_336,
      },
      "rule, slow": {
        lines: 4_191,
        opening: 603,
        announcements: 536,
        announcedResults: 536,
        cashOuts: 294,
        busts: 1_276,
      },
      "late riding, slow": {
        lines: 4_115,
        opening: 554,
        announcements: 859,
        announcedResults: 859,
        cashOuts: 0,
        busts: 1_165,
      },
    });
  });
});
