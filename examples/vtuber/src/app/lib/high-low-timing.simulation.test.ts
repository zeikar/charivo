// Pins High-Low's turn-by-turn play against the real Director. Each seed is
// its own show on HIGH_LOW_SHOW_PLAN: the real game brain plays one deck in
// Haru's style, started as the High-Low segment begins, with the scripted
// viewers on, and its frames, line reports and floor reports go through the
// show's own pieces on a virtual clock. Lines are short ones, as the persona
// now asks for. Every card waits for the last game line and for a quiet
// floor, no game line is cut by a game line or removed while it could still
// be spoken, and a deck fits its segment. Talking about every third routine
// card, as Haru does, also speaks less than talking about every one.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { createHighLowGame } from "../../game/high-low/game";
import type { HighLowSeat } from "../../game/high-low/match";
import {
  createHighLowRulePlayer,
  decisive,
  TURN_REASON,
} from "../../game/high-low/player";
import type { HighLowStyle } from "../../game/high-low/style";
import { GATED_TTL_MS } from "../../game/lines";
import {
  LLM_PLAYER_TIMEOUT_MS,
  MAX_LLM_CALLS_PER_TASK,
} from "../../game/llm-choice";
import { DEFAULT_OUTBOX_TIMING } from "../../game/outbox";
import type { GameHiLoFrame, GameNotifyMessage } from "../../game/protocol";
import { HARU_HIGH_LOW_STYLE } from "./character";
import { FAKE_VIEWER_SCRIPT } from "./fake-viewers";
import {
  frameAfter,
  runGame,
  type Fate,
  type Run,
  type Sent,
} from "./floor-gating.harness";
import { createScriptedSource } from "./scripted-source";
import {
  HIGH_LOW_SEGMENT,
  HIGH_LOW_SHOW_PLAN,
  SHOW_DIRECTOR_CONFIG,
} from "./show-plan";

const SEGMENT = HIGH_LOW_SHOW_PLAN.segments.indexOf(HIGH_LOW_SEGMENT);

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

const { moveCadenceMs, pendingMinShowMs, lineStartMs } = DEFAULT_OUTBOX_TIMING;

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

/** The deck's first frame to its `over` frame. */
function deckMs({ run }: Show): number {
  const first = run.sent.find((record) => "view" in record)!;
  return run.ends[0].at - first.at;
}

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

describe("High-Low's turn-by-turn play against the show's Director", () => {
  const shows: Show[] = [];

  // The shows only record; every test reads the same ones.
  beforeAll(async () => {
    await virtually(async () => {
      for (const seat of ["rule", "late riding"] as const) {
        for (const seed of SEEDS) {
          shows.push(await playShow(seed, seat, shortLineMs));
        }
      }
    });
  }, 120_000);

  const label = (show: Show) => `seed ${show.seed}, ${show.seat} seat`;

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

    expect(
      shows.some((show) =>
        show.fates.some(
          (fate) =>
            fate.start === null &&
            fate.dropped?.reason === "stale" &&
            frameAfter(show.run, fate.sentIndex) !== null,
        ),
      ),
      "a game line that went unspoken behind another line, the deck going on",
    ).toBe(true);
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
    // Measured: she speaks 72% of a deck on every card and 55% on every
    // third, with 0.6 idle lines a deck. With idle talk 3 s after a line,
    // the silent cards filled with it: 8.6 idle lines a deck, and 69%.
    expect(haru.idle).toBeLessThan(2);
    expect(haru.share).toBeLessThan(everyCard.share * 0.9);
  }, 120_000);
});

// The first of seeds 1 to 8 with such a pair; seed 1 has none.
const SHORTEST_GAP_SEED = 3;

describe("the shortest gap between two High-Low lines", () => {
  it("lets a low or normal result follow its announcement within 2 s, and refuses neither", async () => {
    // Every line 1,500 ms long, so an announcement that starts at once is
    // over before a late decision's pending minimum is.
    const show = await virtually(() =>
      playShow(SHORTEST_GAP_SEED, "late riding", () => 1_500),
    );
    const pair = show.fates.flatMap((fate, i) => {
      const result = show.fates[i + 1];
      return fate.kind === "announcement" &&
        result !== undefined &&
        result.message.urgency !== "high" &&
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
    // A waited line starts while the game still waits for it, or never.
    expect(lineStartMs - GATED_TTL_MS).toBeGreaterThanOrEqual(2_000);
  });
});

// Room left in the segment for what the simulation leaves out: viewers typing
// live, whose answers each hold the floor for about 10 s.
const SEGMENT_MARGIN_MS = 60_000;

describe("a High-Low deck in its segment", () => {
  const WIDE = 200;

  it("ends every deck of the first 200 seeds a margin before the segment does, on the slow line model", async () => {
    const longest = { ms: 0, seed: 0 };
    await virtually(async () => {
      for (let seed = 1; seed <= WIDE; seed++) {
        const show = await playShow(seed, "late riding", slowLineMs);
        const { run } = show;
        expect(run.ends, `seed ${seed}`).toHaveLength(1);
        expect(
          run.segmentEndsAt - (run.ends[0].at - run.showStartedAt),
          `seed ${seed}`,
        ).toBeGreaterThanOrEqual(SEGMENT_MARGIN_MS);
        const ms = deckMs(show);
        if (ms > longest.ms) Object.assign(longest, { ms, seed });
      }
    });
    // The longest deck, which the README quotes beside the segment's 540 s.
    expect(longest).toEqual({ ms: 471_900, seed: 135 });
  }, 300_000);
});
