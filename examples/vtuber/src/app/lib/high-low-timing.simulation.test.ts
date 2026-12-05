// Pins High-Low's floor-gated play against the real Director. Each seed is
// its own show on HIGH_LOW_SHOW_PLAN: the real game brain plays one deck in
// Haru's style, started as the High-Low segment begins, and its frames and
// line reports go through the show's own pieces on a virtual clock. The deck
// ends before the segment would cancel it, a gated line (a decisive call's
// announcement, a cash-out's, a bust's) never starts after the frame it gates
// and is over by the time that frame lands, a decisive turn never begins
// while a game line she started earlier is still being spoken, and no game
// line is refused for arriving too soon (`source-cooldown`).

import { beforeAll, describe, expect, it, vi } from "vitest";
import { createHighLowGame } from "../../game/high-low/game";
import type { HighLowSeat } from "../../game/high-low/match";
import { createHighLowRulePlayer, decisive } from "../../game/high-low/player";
import type { HighLowStyle } from "../../game/high-low/style";
import { GATED_TTL_MS } from "../../game/lines";
import { DEFAULT_OUTBOX_TIMING } from "../../game/outbox";
import type { GameHiLoFrame, GameNotifyMessage } from "../../game/protocol";
import { HARU_HIGH_LOW_STYLE } from "./character";
import {
  frameAfter,
  frameBefore,
  routineLinesEndingAt,
  runGame,
  type Fate,
  type Run,
} from "./floor-gating.harness";
import { HIGH_LOW_SEGMENT, HIGH_LOW_SHOW_PLAN } from "./show-plan";

const SEGMENT = HIGH_LOW_SHOW_PLAN.segments.indexOf(HIGH_LOW_SEGMENT);

// Decks as the rule player plays them in Haru's style. Each of these reaches
// every moment the coupling has on its own; the others widen the check that a
// deck fits its segment.
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

const { moveCadenceMs } = DEFAULT_OUTBOX_TIMING;

const ANNOUNCEMENT = /^(It is a close call on |You let your big pot of )/;
const CASH_OUT = /^You cashed out /;
const BUST = /^You called (higher|lower) on .+: bust, losing /;
const END_LINE = /^That deck is over: /;

type LineKind = "announcement" | "cash-out" | "bust" | "end" | "routine";

function lineKind(message: GameNotifyMessage): LineKind {
  if (message.ttlMs !== GATED_TTL_MS) return "routine";
  if (ANNOUNCEMENT.test(message.text)) return "announcement";
  if (CASH_OUT.test(message.text)) return "cash-out";
  if (END_LINE.test(message.text)) return "end";
  if (BUST.test(message.text)) return "bust";
  throw new Error(`unknown gated line: ${message.text}`);
}

/** The rule player, recording the instant each decisive decision is requested. */
function recordingSeat(style: HighLowStyle, requests: number[]): HighLowSeat {
  const rule = createHighLowRulePlayer(style);
  return {
    player: {
      decide(view, options) {
        // The same test match.ts uses to tell a decisive turn from a routine
        // one.
        if (decisive(view, style) !== null) requests.push(Date.now());
        return rule.decide(view, options);
      },
    },
    usage: () => ({ llmCalls: 0, tokens: 0 }),
  };
}

function playDeck(seed: number) {
  return runGame([seed], {
    plan: HIGH_LOW_SHOW_PLAN,
    segment: SEGMENT,
    games: (requests) => [
      createHighLowGame({
        createSeat: (style) => recordingSeat(style, requests),
      }),
    ],
    start: { text: "start high-low", data: HARU_HIGH_LOW_STYLE },
    ends: (view) => view.type === "hilo" && view.status === "over",
    lineKind,
  });
}

interface Show {
  seed: number;
  run: Run<LineKind>;
  fates: Fate<LineKind>[];
}

const hilo = (frame: { view: unknown }) => frame.view as GameHiLoFrame;

/** The deck's first frame to its `over` frame. */
function deckMs({ run }: Show): number {
  const first = run.sent.find((record) => "view" in record)!;
  return run.ends[0].at - first.at;
}

/** Whether a line of `kind` ended and then held the next run's first turn frame. */
function heldNextRun(show: Show, kind: "cash-out" | "bust"): boolean {
  return show.fates.some((fate) => {
    const next = frameAfter(show.run, fate.sentIndex);
    return (
      fate.kind === kind &&
      fate.end !== null &&
      next !== null &&
      hilo(next).outcome === undefined &&
      hilo(next).rungs.length === 0 &&
      next.at >= fate.end.at + moveCadenceMs
    );
  });
}

/** A reveal of a routine call landing while a routine line was being spoken. */
function routineCallUnderLine(show: Show): boolean {
  const { sent } = show.run;
  let turnIndex = -1;
  return sent.some((record, index) => {
    if (!("view" in record)) return false;
    const frame = hilo(record);
    if (frame.outcome === undefined) {
      turnIndex = index;
      return false;
    }
    if (frame.outcome === "banked") return false;
    // A decisive call's announcement goes out between its pending frame and
    // its reveal; a routine call sends no gated line there.
    const announced = show.fates.some(
      (fate) =>
        fate.kind === "announcement" &&
        fate.sentIndex > turnIndex &&
        fate.sentIndex < index,
    );
    return (
      !announced &&
      show.fates.some(
        (fate) =>
          fate.kind === "routine" &&
          fate.start !== null &&
          fate.start.at < record.at &&
          fate.end !== null &&
          fate.end.at > record.at,
      )
    );
  });
}

describe("High-Low's floor-gated play against the show's Director", () => {
  const shows: Show[] = [];

  // The shows only record; every test reads the same ones.
  beforeAll(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
    try {
      for (const seed of SEEDS) {
        const run = playDeck(seed);
        await run.play();
        shows.push({ seed, run, fates: run.fates() });
      }
    } finally {
      vi.useRealTimers();
    }
  }, 120_000);

  it("ends every deck before its show's High-Low segment does", () => {
    for (const { seed, run } of shows) {
      const first = run.sent.find((record) => "view" in record)!;
      expect(first.at - run.showStartedAt, `seed ${seed}`).toBe(
        run.segmentStartsAt,
      );
      expect(run.ends, `seed ${seed}`).toHaveLength(1);
      expect(run.ends[0].at - run.showStartedAt, `seed ${seed}`).toBeLessThan(
        run.segmentEndsAt,
      );
    }
    // The longest deck, which the README quotes beside the segment's 540 s.
    expect(Math.max(...shows.map(deckMs))).toBe(483_500);
  });

  it("reaches every moment the coupling has", () => {
    // An announcement spoken to its end before its card turns.
    expect(
      shows.some((show) =>
        show.fates.some((fate) => {
          const reveal = frameAfter(show.run, fate.sentIndex);
          return (
            fate.kind === "announcement" &&
            fate.end?.result.status === "completed" &&
            reveal !== null &&
            reveal.at >= fate.end.at
          );
        }),
      ),
      "an announcement spoken to its end before its card turns",
    ).toBe(true);

    expect(
      shows.some((show) => heldNextRun(show, "cash-out")),
      "a cash-out whose line held the next run's first turn frame",
    ).toBe(true);
    expect(
      shows.some((show) => heldNextRun(show, "bust")),
      "a bust whose line held the next run's first turn frame",
    ).toBe(true);

    // A decisive turn held for a routine game line: requested the instant
    // that line ended, after its call-less turn frame went out. The deck's
    // first turn reuses the opening frame, so there the request must also be
    // later than the cadence after it.
    expect(
      shows.some((show) => {
        const first = show.run.sent.find((record) => "view" in record);
        return show.run.requests.some((at) => {
          const previous = frameBefore(show.run, at);
          if (
            previous === null ||
            routineLinesEndingAt(show.fates, at).length === 0
          ) {
            return false;
          }
          const frame = hilo(previous);
          if (frame.outcome !== undefined || frame.pending !== undefined) {
            return false;
          }
          return previous !== first || at > previous.at + moveCadenceMs;
        });
      }),
      "a decisive turn held for a routine game line",
    ).toBe(true);

    expect(
      shows.some(routineCallUnderLine),
      "a routine call turned while a routine line was being spoken",
    ).toBe(true);
  });

  it("never starts a gated line after the frame it gates, and lands that frame after the line", () => {
    for (const { seed, run, fates } of shows) {
      const gated = fates.filter((fate) => fate.kind !== "routine");
      expect(gated.length, `seed ${seed}`).toBeGreaterThan(0);
      for (const fate of gated) {
        const what = `seed ${seed}: ${fate.message.text}`;
        // A gated line that cannot start within its TTL is skipped, and lost
        // no other way.
        if (fate.start === null) {
          expect(fate.dropped?.reason, what).toBe("stale");
        }
        // The reveal, or the next run's first turn frame; the deck's end line
        // gates nothing.
        const frame = frameAfter(run, fate.sentIndex);
        if (fate.kind === "end") {
          expect(frame, what).toBeNull();
          continue;
        }
        expect(frame, what).not.toBeNull();
        if (fate.start === null) continue;
        expect(fate.start.at, what).toBeLessThanOrEqual(frame!.at);
        expect(fate.end, what).not.toBeNull();
        expect(frame!.at, what).toBeGreaterThanOrEqual(fate.end!.at);
      }
    }
  });

  it("begins no decisive turn while a game line she started earlier is being spoken", () => {
    for (const { seed, run, fates } of shows) {
      expect(run.requests.length, `seed ${seed}`).toBeGreaterThan(0);
      const routine = fates.filter(
        (fate) => fate.kind === "routine" && fate.start !== null,
      );
      for (const at of run.requests) {
        for (const fate of routine) {
          if (fate.start!.at >= at) continue;
          const what = `seed ${seed}: ${fate.message.text}`;
          expect(fate.end, what).not.toBeNull();
          expect(fate.end!.at, what).toBeLessThanOrEqual(at);
        }
        // The hold ended because she finished the line, not because it was
        // cut or ran into the lineSpeakMs bound.
        for (const fate of routineLinesEndingAt(fates, at)) {
          expect(
            fate.end!.result.status,
            `seed ${seed}: ${fate.message.text}`,
          ).toBe("completed");
        }
      }
    }
  });

  it("has no game line refused for arriving too soon", () => {
    for (const { seed, run } of shows) {
      expect(run.ignoredReasons(), `seed ${seed}`).not.toContain(
        "source-cooldown",
      );
    }
  });
});

// A known limit, not a guarantee: a deck still running when the segment ends
// is canceled, as a board is. Seeds 1 to 8 above fit; over a wider range a few
// decks do not.
describe("High-Low decks that do not fit the segment", () => {
  const WIDE = 200;

  it("leaves 3 of the first 200 seeds unfinished when the segment ends", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
    const cut: number[] = [];
    try {
      for (let seed = 1; seed <= WIDE; seed++) {
        try {
          await playDeck(seed).play();
        } catch (error) {
          // The harness throws when the segment ends with the deck unfinished.
          if (!/left the game segment/.test(String(error))) throw error;
          cut.push(seed);
        }
      }
    } finally {
      vi.useRealTimers();
    }
    // 1.5 %.
    expect(cut).toEqual([40, 73, 135]);
  }, 300_000);
});
