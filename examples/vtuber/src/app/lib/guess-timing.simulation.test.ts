// Pins the game's guess timing against the real Director: guess results go
// through the real outbox and the real game source into createDirector with
// the show's own config, on a virtual clock. A face-only reflex, a hold, then
// one spoken result per guess must never be refused for arriving too soon
// (`source-cooldown`) or too late (`expired`).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationBrain } from "@charivo/core";
import {
  createDirector,
  type DirectorLogEntry,
  type IgnoreReason,
  type ShowPlan,
} from "../../director";
import { createFakePort } from "../../director/fake-port";
import {
  createCharivoGameSource,
  type GameFeedEvent,
  type GameSourceReport,
} from "../../adapters/charivo-game-source";
import { createOutbox, DEFAULT_OUTBOX_TIMING } from "../../game/outbox";
import { parseGameFrame } from "../../game/protocol";
import {
  guessPendingDraft,
  rankMoments,
  SPOKEN_TTL_MS,
  stateText,
  type BoardState,
  type Moment,
} from "../../game/salience";
import { SHOW_DIRECTOR_CONFIG } from "./show-plan";

const PLAN: ShowPlan = {
  segments: [
    { kind: "opening", title: "Hello", cue: "Open.", durationMs: 30_000 },
    {
      kind: "topic",
      title: "Playing Minesweeper",
      cue: "Play.",
      durationMs: 3_600_000,
    },
    { kind: "ending", title: "Bye", cue: "Say goodbye." },
  ],
};

const GUESSES = 90;
const FIRST_GUESS_AT = 40_000;
const SLOW_PERIOD_MS = 37_300;
const SATURATED_PERIOD_MS = 6_000;
const HOLD_MS = DEFAULT_OUTBOX_TIMING.guessHoldMaxMs;

// 2.7 s before a game line is spoken (the reply's median 2.2 s on
// gpt-5.6-terra and the local voice's first audio; a game line skips the
// classification), then 9-14 s of audio, varied by line: what a live show
// measured on 2026-12-04.
function lineDurationMs(index: number): number {
  return 2_700 + 9_000 + ((index * 2_300) % 5_000);
}

// Every third guess is a boom. Each cell is distinct, so a result's text
// names its guess.
function guessMoment(index: number): Moment {
  const cell = { col: index % 16, row: Math.floor(index / 16) };
  const boom = index % 3 === 2;
  const board: BoardState = {
    difficulty: "intermediate",
    status: boom ? "lost" : "playing",
    safeTotal: 216,
    safeLeft: 100,
    minesLeft: 20,
    guesses: index + 1,
  };
  return {
    events: boom
      ? [{ type: "boom", ...cell }]
      : [{ type: "opened", ...cell, number: 1, cascade: 1 }],
    move: {
      kind: "guess",
      risk: 0.5,
      by: "rule",
      reason: "lowest risk",
      exact: true,
    },
    board,
  };
}

interface Result {
  text: string;
  boom: boolean;
}

function runShow(periodMs: number) {
  const listeners = new Set<(event: GameFeedEvent) => void>();
  const sentSpoken: string[] = [];
  let ids = 0;
  const outbox = createOutbox({
    send(raw) {
      const parsed = parseGameFrame(raw);
      if (!parsed.success || !("message" in parsed)) return;
      const { message } = parsed;
      if (message.type === "notify" && message.speak !== false) {
        sentSpoken.push(message.text);
      }
      for (const listener of listeners) listener({ kind: "message", message });
    },
    now: () => Date.now(),
    newId: () => `g${++ids}`,
  });

  const reports: GameSourceReport[] = [];
  const brain: Pick<ConversationBrain, "submit"> = {
    submit: () => ({
      id: "m",
      done: Promise.resolve({ status: "silent" }),
      cancel: async () => {},
    }),
  };
  const source = createCharivoGameSource({
    feed: {
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    brain,
    body: { react: () => ({ resolved: {}, release() {} }) },
    report: (entry) => reports.push(entry),
  });

  const director = createDirector({
    port: createFakePort({ durationMs: lineDurationMs }),
    plan: PLAN,
    config: SHOW_DIRECTOR_CONFIG,
    sources: [source],
  });
  const log: DirectorLogEntry[] = [];
  director.subscribe((_snapshot, entries) => log.push(...entries));

  // The match's guess flow: reflex, hold, then the board's state and the
  // result, in that order.
  const results: Result[] = [];
  const controller = new AbortController();
  for (let i = 0; i < GUESSES; i++) {
    setTimeout(
      async () => {
        outbox.reflex(guessPendingDraft());
        await outbox.wait(HOLD_MS, controller.signal);
        const moment = guessMoment(i);
        const candidates = rankMoments(moment);
        results.push({
          text: candidates[0].draft.text,
          boom: moment.board.status === "lost",
        });
        outbox.state(stateText(moment.board, []));
        outbox.offer(candidates);
      },
      FIRST_GUESS_AT + i * periodMs,
    );
  }

  director.start();
  return { director, log, results, sentSpoken, reports, controller };
}

interface Tally {
  /** Results the match offered; the outbox sends only the best of those it holds. */
  offered: number;
  sent: number;
  spoken: number;
  stale: number;
  /** Dropped for a newer urgent result: a boom over a queued safe result. */
  superseded: number;
  /** From the Director's decision to the line's start, slowest first. */
  waitsMs: number[];
  ignored: Partial<Record<IgnoreReason, number>>;
}

function tally(
  results: readonly Result[],
  sentSpoken: readonly string[],
  log: readonly DirectorLogEntry[],
) {
  const out = {
    safe: {
      offered: 0,
      sent: 0,
      spoken: 0,
      stale: 0,
      superseded: 0,
      waitsMs: [],
      ignored: {},
    } as Tally,
    boom: {
      offered: 0,
      sent: 0,
      spoken: 0,
      stale: 0,
      superseded: 0,
      waitsMs: [],
      ignored: {},
    } as Tally,
  };
  for (const result of results) {
    const t = result.boom ? out.boom : out.safe;
    t.offered++;
    if (!sentSpoken.includes(result.text)) continue;
    t.sent++;
    const decision = log.find(
      (e) =>
        e.kind === "decision" &&
        e.event.kind === "agent" &&
        e.event.text === result.text,
    );
    if (decision?.kind !== "decision") {
      throw new Error(`no Director decision for "${result.text}"`);
    }
    if (decision.decision.kind === "ignore") {
      const { reason } = decision.decision;
      t.ignored[reason] = (t.ignored[reason] ?? 0) + 1;
      continue;
    }
    const { id } = decision.decision.line;
    const start = log.find((e) => e.kind === "line-start" && e.line.id === id);
    const drop = log.find((e) => e.kind === "line-dropped" && e.line.id === id);
    if (start) {
      t.spoken++;
      t.waitsMs.push(start.at - decision.at);
    } else if (drop?.kind === "line-dropped") {
      t[drop.reason]++;
    }
  }
  for (const t of [out.safe, out.boom]) t.waitsMs.sort((a, b) => b - a);
  return out;
}

/** Every reason any notify the outbox sent was ignored for. */
function ignoredReasons(
  sentSpoken: readonly string[],
  log: readonly DirectorLogEntry[],
): IgnoreReason[] {
  return log.flatMap((e) =>
    e.kind === "decision" &&
    e.event.kind === "agent" &&
    sentSpoken.includes(e.event.text) &&
    e.decision.kind === "ignore"
      ? [e.decision.reason]
      : [],
  );
}

async function simulate(periodMs: number) {
  const run = runShow(periodMs);
  await vi.advanceTimersByTimeAsync(
    FIRST_GUESS_AT + GUESSES * periodMs + 60_000,
  );
  run.controller.abort();
  await run.director.stop();
  expect(run.results).toHaveLength(GUESSES);
  expect(run.reports.filter((r) => r.kind !== "reflex")).toEqual([]);
  return {
    ...run,
    tally: tally(run.results, run.sentSpoken, run.log),
    ignored: ignoredReasons(run.sentSpoken, run.log),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("guess timing against the show's Director", () => {
  it("keeps the outbox's margins over the Director's pacing", () => {
    const t = DEFAULT_OUTBOX_TIMING;
    const c = SHOW_DIRECTOR_CONFIG;
    expect(t.spokenGapMs).toBeGreaterThan(c.agentCooldownMs);
    expect(t.highGapMs).toBeGreaterThan(c.interruptCooldownMs);
    expect(SPOKEN_TTL_MS).toBeGreaterThanOrEqual(20_000);
    expect(SPOKEN_TTL_MS).toBeGreaterThan(c.minLineIntervalMs);
    expect(SPOKEN_TTL_MS).toBeGreaterThan(c.failedLineBackoffMs);
    expect(t.guessHoldMaxMs).toBeLessThanOrEqual(3_000);
  });

  it("speaks every result when guesses are 37.3 s apart", async () => {
    const { tally, ignored } = await simulate(SLOW_PERIOD_MS);
    expect(ignored).toEqual([]);
    expect(tally).toMatchObject({
      safe: { offered: 60, sent: 60, spoken: 60, stale: 0, superseded: 0 },
      boom: { offered: 30, sent: 30, spoken: 30, stale: 0, superseded: 0 },
    });
    // A boom cuts the line about the previous guess and starts at once.
    expect(tally.boom.waitsMs[0]).toBe(0);
  });

  it("speaks every boom and refuses no result for timing when guesses are 6 s apart", async () => {
    const { tally, ignored } = await simulate(SATURATED_PERIOD_MS);
    expect(ignored).not.toContain("source-cooldown");
    expect(ignored).not.toContain("expired");
    // Measured and pinned. A safe result offered inside the spoken gap is
    // held, and is dropped when a boom is sent first or another result is
    // already held, so 29 of 60 are never sent. Of the 31 sent, one is dropped
    // for the boom that followed it; none goes stale or is refused.
    expect(tally).toMatchObject({
      safe: { offered: 60, sent: 31, spoken: 30, stale: 0, superseded: 1 },
      boom: { offered: 30, sent: 30, spoken: 30, stale: 0, superseded: 0 },
    });
    expect(tally.boom.waitsMs[0]).toBe(0);
    expect(ignored).toEqual([]);
  });
});
