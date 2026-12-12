import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HARU_HIGH_LOW_STYLE } from "../../app/lib/character";
import { WAITED_TTL_MS } from "../lines.ts";
import {
  createOutbox,
  DEFAULT_OUTBOX_TIMING,
  type LineState,
  type OutboxTiming,
} from "../outbox.ts";
import { parseGameFrame } from "../protocol.ts";
import type { GameHiLoFrame, GameMessage } from "../protocol.ts";
import { createHighLow, HIGH_LOW_CALLS } from "./deck.ts";
import type { Call, HighLowAction, HighLowView } from "./deck.ts";
import {
  bankedFrame,
  CANCELED_DECK_STATE_TEXT,
  createHighLowMatch,
  revealFrame,
  turnFrame,
  type HighLowResult,
  type HighLowSeat,
} from "./match.ts";
import {
  createHighLowRulePlayer,
  decisive,
  type HighLowPlayer,
} from "./player.ts";
import { rankTurn } from "./salience.ts";
import type { HighLowStyle } from "./style.ts";

vi.mock("./salience.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./salience.ts")>();
  return { ...actual, rankTurn: vi.fn(actual.rankTurn) };
});

const STYLE: HighLowStyle = HARU_HIGH_LOW_STYLE;
// A line on every routine card, for the tests that look for one.
const EVERY_CARD: HighLowStyle = { ...STYLE, talkEvery: 1 };

// Seeded decks as the rule player plays them in Haru's style.
// A routine right call, then a routine bust that loses it, then a bust on
// the next run's first call.
const RIGHT_THEN_BUST = 3;
// The first turn is a close call; the rule's higher comes up right.
const CLOSE_FIRST = 1;
// Four routine right calls, then a pot turn the rule cashes out.
const POT_CASH_OUT = 29;
// The deck's first call busts.
const BUST_FIRST_CALL = 2;
// A push on the deck's first call, then a bust with no right call.
const BUST_AFTER_PUSH = 33;
// Seven routine right calls before the first decisive turn.
const LONG_ROUTINE = 31;
// Two routine right calls, a close call that busts, then a routine right
// call, a push and another routine right call.
const ROUTINE_AROUND_CLOSE = 51;

const { moveCadenceMs, pendingMinShowMs, lineSpeakMs } = DEFAULT_OUTBOX_TIMING;
// A High-Low line is waited for a margin past its TTL, longer than the
// outbox's default start wait.
const lineStartMs = WAITED_TTL_MS + 2_000;
const DECK_START = /^You started a new deck/;
const ANNOUNCEMENT = /^(It is a close call on|You let your big pot)/;
const CASH_OUT_LINE = /^You cashed out/;
const BUST_LINE = /: bust, losing /;
const END_LINE = /^That deck is over: /;

// The show the game follows, by identity.
const SHOW = { name: "show" };
const SHOWING = () => SHOW;

type Frame = { at: number; raw: string } & (
  | { kind: "hilo"; hilo: GameHiLoFrame }
  | { kind: "message"; message: GameMessage }
);

/** The show's report on a sent notify. */
type Answer = (id: string, state: LineState) => void;

const ZERO_USAGE = () => ({ llmCalls: 0, tokens: 0 });
const DECIDE = { signal: new AbortController().signal, deadlineAt: 0 };

function setup(options: {
  seed: number;
  round?: number;
  /** Haru's by default. */
  style?: HighLowStyle;
  player?: HighLowPlayer;
  usage?: HighLowSeat["usage"];
  timing?: Partial<OutboxTiming>;
  outbox?: ReturnType<typeof createOutbox>;
  frames?: Frame[];
  listener?: () => unknown;
  /** Sees each frame as it is sent, as the show would, and may answer it. */
  onSend?: (frame: Frame, answer: Answer) => void;
}) {
  const frames = options.frames ?? [];
  const answer: Answer = (id, state) => outbox.line(id, state, SHOW);
  const outbox =
    options.outbox ??
    createOutbox({
      send: (raw) => {
        const result = parseGameFrame(raw);
        if (!result.success) throw new Error(`invalid frame: ${raw}`);
        let frame: Frame;
        if ("view" in result) {
          if (result.view.type !== "hilo") {
            throw new Error(`unexpected view frame: ${raw}`);
          }
          frame = { at: Date.now(), raw, kind: "hilo", hilo: result.view };
        } else {
          frame = {
            at: Date.now(),
            raw,
            kind: "message",
            message: result.message,
          };
        }
        frames.push(frame);
        options.onSend?.(frame, answer);
      },
      now: () => Date.now(),
      newId: (() => {
        let n = 0;
        return () => `n${++n}`;
      })(),
      timing: options.timing,
      listener: options.listener,
    });
  const ends: { at: number; result: HighLowResult; sent: number }[] = [];
  const progress: string[] = [];
  const style = options.style ?? STYLE;
  const match = createHighLowMatch({
    seed: options.seed,
    round: options.round,
    style,
    seat: {
      player: options.player ?? createHighLowRulePlayer(style),
      usage: options.usage ?? ZERO_USAGE,
    },
    outbox,
    now: () => Date.now(),
    onProgress: (line) => progress.push(line),
    onEnd: (result) =>
      ends.push({ at: Date.now(), result, sent: frames.length }),
  });
  return { match, outbox, frames, ends, progress, answer };
}

/** A show that ends each spoken line as it arrives, except those matching `keep`. */
const answering =
  (keep?: RegExp) =>
  (frame: Frame, answer: Answer): void => {
    if (frame.kind !== "message" || frame.message.type !== "notify") return;
    const { id, text, speak } = frame.message;
    if (speak === false || keep?.test(text)) return;
    answer(id!, "over");
  };

/** A show that ends the deck's first line as it is sent and answers nothing else. */
const openingOver = (frame: Frame, answer: Answer): void => {
  if (DECK_START.test(notifyText(frame))) answer(notifyId(frame), "over");
};

/** Advances virtual time in steps until `done` holds. */
async function advanceUntil(done: () => boolean) {
  for (let ms = 0; !done(); ms += 100) {
    if (ms > 1_800_000) throw new Error("advanceUntil: never happened");
    await vi.advanceTimersByTimeAsync(100);
  }
}

async function runToEnd(match: { start(): Promise<void> }) {
  const done = match.start();
  await vi.runAllTimersAsync();
  await done;
}

const hilos = (frames: Frame[]) =>
  frames.flatMap((f) => (f.kind === "hilo" ? [f.hilo] : []));
const hiloTimes = (frames: Frame[], from = 0) =>
  frames.flatMap((f) => (f.kind === "hilo" ? [f.at - from] : []));
const notifyOf = (frame: Frame) =>
  frame.kind === "message" && frame.message.type === "notify"
    ? frame.message
    : null;
const notifyId = (frame: Frame) => notifyOf(frame)?.id ?? "";
const notifyText = (frame: Frame) => notifyOf(frame)?.text ?? "";
const isReflex = (f: Frame) => notifyOf(f)?.speak === false;
/** The index of the first spoken notify whose text matches, or -1. */
const spokenAt = (frames: Frame[], text: RegExp) =>
  frames.findIndex((f) => {
    const notify = notifyOf(f);
    return notify !== null && notify.speak !== false && text.test(notify.text);
  });
/** The index of the first view frame after `from`, or -1. */
const nextHilo = (frames: Frame[], from: number) =>
  frames.findIndex((f, i) => i > from && f.kind === "hilo");
const turns = () => vi.mocked(rankTurn).mock.calls.map(([turn]) => turn);
/** A turn frame for a decisive turn: no call yet and nothing settled. */
const isOpenTurn = (f: Frame) =>
  f.kind === "hilo" &&
  f.hilo.pending === undefined &&
  f.hilo.outcome === undefined;
const isSpoken = (f: Frame) => {
  const notify = notifyOf(f);
  return notify !== null && notify.speak !== false;
};
/** For each call's reveal, whether a spoken line went out before the next view frame. */
const revealLines = (frames: Frame[]) =>
  frames.flatMap((f, i) => {
    if (f.kind !== "hilo" || f.hilo.drawn === undefined) return [];
    const next = nextHilo(frames, i);
    return [frames.slice(i + 1, next === -1 ? undefined : next).some(isSpoken)];
  });
/** The times of a routine run's frames from the opening: a turn frame and a reveal per call, on the cadence. */
const routineTimes = (calls: number) => [
  0,
  ...Array.from({ length: calls }, (_, k) => [
    (k + 1) * moveCadenceMs + k * pendingMinShowMs,
    (k + 1) * (moveCadenceMs + pendingMinShowMs),
  ]).flat(),
];

/** Only the canceled view and the canceled state went out. */
function expectOnlyCanceled(after: Frame[]) {
  expect(after).toHaveLength(2);
  expect(after[0].kind === "hilo" && after[0].hilo.status).toBe("canceled");
  expect(after[1].kind === "message" && after[1].message).toEqual({
    type: "context",
    key: "state",
    text: CANCELED_DECK_STATE_TEXT,
  });
}

/** The rule player's run on `seed`: the view frames a correct match sends. */
async function baselineHilos(seed: number) {
  const { match, frames } = setup({ seed });
  await runToEnd(match);
  vi.mocked(rankTurn).mockClear();
  return hilos(frames);
}

/** A player that answers with `override` where it gives an answer, else the rule pick. */
function overridingPlayer(
  override: (view: HighLowView, rule: HighLowAction) => HighLowAction | null,
): HighLowPlayer {
  const rule = createHighLowRulePlayer(STYLE);
  return {
    async decide(view, options) {
      const pick = await rule.decide(view, options);
      const action = override(view, pick.action);
      return action === null ? pick : { action, reason: "mine", by: "llm" };
    },
  };
}

/** A player whose decisive turns wait until the test releases them. */
function gatedPlayer() {
  const rule = createHighLowRulePlayer(STYLE);
  const calls: { signal: AbortSignal; release: () => void }[] = [];
  const player: HighLowPlayer = {
    decide(view, options) {
      if (decisive(view, STYLE) === null) return rule.decide(view, options);
      return new Promise((resolve) => {
        calls.push({
          signal: options.signal,
          release: () => resolve(rule.decide(view, options)),
        });
      });
    },
  };
  return { player, calls };
}

/** The deck on `seed` played by the rule until `at` holds for the turn view, and the rule's action there. */
async function turnWhere(seed: number, at: (view: HighLowView) => boolean) {
  const deck = createHighLow({ seed });
  const rule = createHighLowRulePlayer(STYLE);
  while (!at(deck.view())) {
    deck.apply((await rule.decide(deck.view(), DECIDE)).action);
  }
  const view = deck.view();
  const { action } = await rule.decide(view, DECIDE);
  return { deck, view, action };
}

/** The deck on `seed` played by the rule up to its `nth` turn. */
function turnOf(seed: number, nth: number) {
  let turn = 0;
  return turnWhere(seed, () => ++turn === nth);
}

function settle(deck: ReturnType<typeof createHighLow>, action: HighLowAction) {
  const result = deck.apply(action);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.settlement;
}

const parses = (frame: GameHiLoFrame) =>
  expect(parseGameFrame(JSON.stringify(frame))).toEqual({
    success: true,
    view: frame,
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(rankTurn).mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the frame builders", () => {
  it("builds a right call's reveal from the call as made, with its new rung", async () => {
    const { deck, view, action } = await turnOf(RIGHT_THEN_BUST, 1);
    expect(action).toBe("higher");
    const settlement = settle(deck, action);
    expect(settlement.outcome).toBe("correct");
    if (settlement.outcome === "banked") throw new Error("not a call");

    const reveal = revealFrame(view, action as Call, settlement);
    expect(reveal).toEqual({
      type: "hilo",
      rev: view.revision + 1,
      status: "playing",
      run: view.run,
      left: view.left,
      calls: view.calls,
      card: view.card,
      higher: view.higher,
      lower: view.lower,
      ifHigher: view.ifHigher,
      ifLower: view.ifLower,
      rungs: [view.ifHigher],
      banked: 0,
      trail: [],
      pending: "higher",
      drawn: settlement.drawn,
      outcome: "correct",
    });
    expect(reveal.card).not.toBe(reveal.drawn);
    parses(reveal);

    const after = deck.view();
    const next = turnFrame(after, "playing");
    expect(next).toEqual({
      type: "hilo",
      rev: after.revision,
      status: "playing",
      run: view.run,
      left: view.left - 1,
      calls: view.calls - 1,
      card: settlement.drawn,
      higher: after.higher,
      lower: after.lower,
      ifHigher: after.ifHigher,
      ifLower: after.ifLower,
      rungs: [view.ifHigher],
      banked: 0,
      trail: [view.card],
    });
    expect(next.rev).toBeGreaterThanOrEqual(reveal.rev);
    parses(next);
  });

  it("builds a bust's reveal with the lost run's rungs and number, and the next run bare", async () => {
    const { deck, view, action } = await turnOf(RIGHT_THEN_BUST, 2);
    expect(view.rungs).toHaveLength(1);
    const settlement = settle(deck, action);
    expect(settlement.outcome).toBe("bust");
    if (settlement.outcome === "banked") throw new Error("not a call");

    const reveal = revealFrame(view, action as Call, settlement);
    expect(reveal).toMatchObject({
      run: view.run,
      card: view.card,
      left: view.left,
      calls: view.calls,
      higher: view.higher,
      lower: view.lower,
      rungs: view.rungs,
      trail: view.trail,
      pending: action,
      drawn: settlement.drawn,
      outcome: "bust",
      status: "playing",
    });
    parses(reveal);

    const next = turnFrame(deck.view(), "playing");
    expect(next).toMatchObject({
      run: view.run + 1,
      card: settlement.drawn,
      rungs: [],
      trail: [],
    });
    expect(next.pending).toBeUndefined();
    parses(next);
  });

  it("builds a push's reveal with the run unchanged", async () => {
    const { deck, view, action } = await turnOf(BUST_AFTER_PUSH, 1);
    const settlement = settle(deck, action);
    expect(settlement.outcome).toBe("push");
    if (settlement.outcome === "banked") throw new Error("not a call");

    const reveal = revealFrame(view, action as Call, settlement);
    expect(reveal).toMatchObject({
      card: view.card,
      calls: view.calls,
      drawn: settlement.drawn,
      rungs: [],
      outcome: "push",
    });
    parses(reveal);
    expect(turnFrame(deck.view(), "playing")).toMatchObject({
      run: view.run,
      card: settlement.drawn,
      calls: view.calls - 1,
      trail: [view.card],
    });
  });

  it("builds a banked frame as its turn frame with the banked rungs and total, and the next run bare", async () => {
    const { deck, view, action } = await turnOf(POT_CASH_OUT, 5);
    expect(action).toBe("cash-out");
    expect(view.rungs).toHaveLength(4);
    const settlement = settle(deck, action);
    if (settlement.outcome !== "banked") throw new Error("not a cash-out");

    const banked = bankedFrame(view, settlement);
    expect(banked).toEqual({
      ...turnFrame(view, "playing"),
      rev: view.revision + 1,
      outcome: "banked",
      rungs: view.rungs,
      banked: view.banked + view.rungs[3],
    });
    expect(banked.pending).toBeUndefined();
    expect(banked.drawn).toBeUndefined();
    parses(banked);

    const next = turnFrame(deck.view(), "playing");
    expect(next).toMatchObject({
      run: view.run + 1,
      card: view.card,
      left: view.left,
      calls: view.calls,
      rungs: [],
      trail: [],
      banked: banked.banked,
    });
    parses(next);
  });

  it("marks the deck's last reveal over, with the run banked as it stands", async () => {
    const { deck, view, action } = await turnWhere(
      RIGHT_THEN_BUST,
      (v) => v.calls === 1,
    );
    expect(view.calls).toBe(1);
    const settlement = settle(deck, action);
    if (settlement.outcome === "banked") throw new Error("not a call");

    const reveal = revealFrame(view, action as Call, settlement);
    expect(reveal.status).toBe("over");
    expect(reveal.banked).toBe(deck.view().banked);
    parses(reveal);
  });

  it("builds a canceled turn frame", async () => {
    const { view } = await turnOf(RIGHT_THEN_BUST, 4);
    const canceled = turnFrame(view, "canceled");
    expect(canceled.status).toBe("canceled");
    parses(canceled);
  });
});

describe("a deck run with no show", () => {
  it("plays a seeded deck to the end, every frame valid", async () => {
    const errors = vi.spyOn(console, "error");
    const { match, frames, ends, progress } = setup({ seed: RIGHT_THEN_BUST });
    await runToEnd(match);

    expect(ends).toHaveLength(1);
    expect(hilos(frames).at(-1)?.status).toBe("over");
    expect(progress.at(-1)).toMatch(
      new RegExp(`^Over: ${HIGH_LOW_CALLS} of ${HIGH_LOW_CALLS} calls made`),
    );
    expect(errors).not.toHaveBeenCalled();
    for (const frame of frames) {
      expect(parseGameFrame(frame.raw).success).toBe(true);
    }
    // Revisions never go down within a deck.
    const revs = hilos(frames).map((h) => h.rev);
    expect(revs).toEqual([...revs].sort((a, b) => a - b));
  });

  it("sends the first frame and its state in the turn of start(), and the deck's first line at once after", async () => {
    const t0 = Date.now();
    const { match, frames } = setup({ seed: RIGHT_THEN_BUST });
    const done = match.start();
    expect(frames).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(0);
    expect(frames).toHaveLength(3);
    expect(frames[2].at).toBe(t0);
    const [first, state, line] = frames;
    expect(first.kind === "hilo" && first.hilo).toMatchObject({
      rev: 0,
      status: "playing",
      run: 1,
      left: 51,
      calls: HIGH_LOW_CALLS,
      rungs: [],
      trail: [],
      banked: 0,
    });
    expect(first.kind === "hilo" && first.hilo.pending).toBeUndefined();
    expect(state.kind === "message" && state.message.type).toBe("context");
    expect(notifyText(line)).toMatch(DECK_START);
    expect(notifyOf(line)?.urgency).toBe("high");

    match.cancel();
    await done;
  });

  it("sends a routine turn's frame with its call the cadence after the last frame, and the reveal the pending minimum later", async () => {
    const t0 = Date.now();
    const { match, frames } = setup({ seed: RIGHT_THEN_BUST });
    const done = match.start();

    await vi.advanceTimersByTimeAsync(moveCadenceMs - 1);
    expect(hilos(frames)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const [opening, turn] = hilos(frames);
    expect(turn).toEqual({ ...opening, pending: "higher" });
    expect(frames.some(isReflex)).toBe(false);

    await vi.advanceTimersByTimeAsync(pendingMinShowMs - 1);
    expect(hilos(frames)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(hilos(frames)[2]).toMatchObject({
      card: opening.card,
      pending: "higher",
      outcome: "correct",
    });
    // The next turn keeps the cadence after the reveal.
    await vi.advanceTimersByTimeAsync(moveCadenceMs);
    expect(hiloTimes(frames, t0)).toEqual([
      0,
      moveCadenceMs,
      moveCadenceMs + pendingMinShowMs,
      2 * moveCadenceMs + pendingMinShowMs,
    ]);
    expect(hilos(frames)[3].pending).toBe("lower");

    match.cancel();
    await done;
  });

  it("on the deck's first turn, sends the reflex, the pending frame and the announcement after the opening frame, and reveals the hold after the reflex", async () => {
    const t0 = Date.now();
    const { match, frames } = setup({ seed: CLOSE_FIRST });
    const done = match.start();
    await vi.advanceTimersByTimeAsync(moveCadenceMs + STYLE.hesitationMs);

    // The opening frame already shows the turn, so it is not sent again.
    expect(frames.filter(isOpenTurn)).toEqual([frames[0]]);
    const reflexAt = frames.findIndex(isReflex);
    const pendingAt = nextHilo(frames, 0);
    const announcedAt = spokenAt(frames, ANNOUNCEMENT);
    const revealAt = nextHilo(frames, pendingAt);
    expect(reflexAt).toBeGreaterThan(0);
    expect(pendingAt).toBeGreaterThan(reflexAt);
    expect(announcedAt).toBe(pendingAt + 1);
    expect(revealAt).toBeGreaterThan(announcedAt);

    const pending = frames[pendingAt];
    const reveal = frames[revealAt];
    expect(pending.kind === "hilo" && pending.hilo.pending).toBe("higher");
    expect(notifyOf(frames[reflexAt])?.affectHint).toBe("nervous");
    expect(notifyOf(frames[announcedAt])).toMatchObject({
      urgency: "high",
      ttlMs: WAITED_TTL_MS,
      affectHint: "nervous",
    });
    expect(notifyText(frames[announcedAt])).toMatch(/^It is a close call on/);
    expect(reveal.kind === "hilo" && reveal.hilo.outcome).toBe("correct");
    for (const i of [reflexAt, pendingAt, announcedAt]) {
      expect(frames[i].at - t0).toBe(moveCadenceMs);
    }
    expect(reveal.at - frames[reflexAt].at).toBe(STYLE.hesitationMs);

    match.cancel();
    await done;
  });

  it("after a reveal, sends a decisive turn's frame with no call before the reflex, and a cash-out's banked frame the hold after it", async () => {
    const { match, frames } = setup({ seed: POT_CASH_OUT });
    const done = match.start();
    await advanceUntil(() => hilos(frames).some((h) => h.outcome === "banked"));

    const reflexAt = frames.findIndex(isReflex);
    const turn = frames[reflexAt - 1];
    expect(isOpenTurn(turn)).toBe(true);
    expect(turn.kind === "hilo" && turn.hilo.rungs).toHaveLength(4);
    expect(turn.at).toBe(frames[reflexAt].at);
    const banked = frames[nextHilo(frames, reflexAt)];
    expect(banked.kind === "hilo" && banked.hilo.outcome).toBe("banked");
    expect(banked.at - frames[reflexAt].at).toBe(STYLE.hesitationMs);

    match.cancel();
    await done;
  });

  it("sends a cash-out's banked frame at the decision when the decision outlasts the hold, with no negative timer", async () => {
    const timers = vi.spyOn(globalThis, "setTimeout");
    const { player, calls } = gatedPlayer();
    const { match, frames } = setup({ seed: POT_CASH_OUT, player });
    const done = match.start();
    await advanceUntil(() => calls.length === 1);
    await vi.advanceTimersByTimeAsync(STYLE.hesitationMs + 486);
    expect(hilos(frames).some((h) => h.outcome === "banked")).toBe(false);

    const releasedAt = Date.now();
    calls[0].release();
    await vi.advanceTimersByTimeAsync(0);
    const banked = frames.find(
      (f) => f.kind === "hilo" && f.hilo.outcome === "banked",
    );
    expect(banked?.at).toBe(releasedAt);
    for (const [, delay] of timers.mock.calls) {
      expect(delay ?? 0).toBeGreaterThanOrEqual(0);
    }

    match.cancel();
    await done;
  });

  it("clamps the hold to the outbox bounds", async () => {
    const { match, frames } = setup({
      seed: CLOSE_FIRST,
      timing: { guessHoldMaxMs: 2_200 },
    });
    const done = match.start();
    await vi.advanceTimersByTimeAsync(5_000);
    const reflexAt = frames.findIndex(isReflex);
    const revealAt = nextHilo(frames, nextHilo(frames, reflexAt));
    expect(frames[revealAt].at - frames[reflexAt].at).toBe(2_200);

    match.cancel();
    await done;
  });

  it("sends each line after its move's view and state frames", async () => {
    const { match, frames } = setup({
      seed: POT_CASH_OUT,
      style: EVERY_CARD,
      timing: { spokenGapMs: 0, stateGapMs: 0, reflexGapMs: 0 },
    });
    await runToEnd(match);

    const lines = frames.flatMap((f, i) => {
      const notify = notifyOf(f);
      return notify && notify.speak !== false && !ANNOUNCEMENT.test(notify.text)
        ? [i]
        : [];
    });
    // The deck's first line and one per call or cash-out.
    expect(lines).toHaveLength(1 + turns().length);
    for (const i of lines) {
      const [view, state] = [frames[i - 2], frames[i - 1]];
      expect(view.kind).toBe("hilo");
      expect(state.kind === "message" && state.message.type).toBe("context");
    }
  });
});

describe("the announcement", () => {
  it("holds the card until the show reports it over", async () => {
    const t0 = Date.now();
    const { match, frames, answer } = setup({
      seed: CLOSE_FIRST,
      listener: SHOWING,
      onSend: openingOver,
    });
    const done = match.start();
    await vi.advanceTimersByTimeAsync(moveCadenceMs);
    const announcedAt = spokenAt(frames, ANNOUNCEMENT);
    expect(frames[announcedAt].at - t0).toBe(moveCadenceMs);

    // Past the hold, and short of the start bound.
    await vi.advanceTimersByTimeAsync(lineStartMs - 1);
    expect(nextHilo(frames, announcedAt)).toBe(-1);
    answer(notifyId(frames[announcedAt]), "over");
    await vi.advanceTimersByTimeAsync(0);
    const reveal = frames[nextHilo(frames, announcedAt)];
    expect(reveal.kind === "hilo" && reveal.hilo.outcome).toBe("correct");
    expect(reveal.at - t0).toBe(moveCadenceMs + lineStartMs - 1);

    match.cancel();
    await done;
  });

  it("after a started, holds the card well past the speak bound, and turns it on over", async () => {
    const t0 = Date.now();
    const { match, frames, answer } = setup({
      seed: CLOSE_FIRST,
      listener: SHOWING,
      onSend: openingOver,
    });
    const done = match.start();
    await vi.advanceTimersByTimeAsync(moveCadenceMs + 1_000);
    const announcedAt = spokenAt(frames, ANNOUNCEMENT);
    answer(notifyId(frames[announcedAt]), "started");

    await vi.advanceTimersByTimeAsync(3 * lineSpeakMs);
    expect(nextHilo(frames, announcedAt)).toBe(-1);
    answer(notifyId(frames[announcedAt]), "over");
    await vi.advanceTimersByTimeAsync(0);
    const reveal = frames[nextHilo(frames, announcedAt)];
    expect(reveal.kind === "hilo" && reveal.hilo.outcome).toBe("correct");
    expect(reveal.at - t0).toBe(moveCadenceMs + 1_000 + 3 * lineSpeakMs);

    match.cancel();
    await done;
  });

  it("with a show that never answers, turns the card the start bound after each announcement, and the deck still ends", async () => {
    const { match, frames, ends } = setup({
      seed: CLOSE_FIRST,
      listener: SHOWING,
    });
    await runToEnd(match);

    expect(ends).toHaveLength(1);
    const announced = frames.flatMap((f, i) =>
      !isReflex(f) && ANNOUNCEMENT.test(notifyText(f)) ? [i] : [],
    );
    expect(announced.length).toBeGreaterThan(0);
    for (const i of announced) {
      expect(frames[nextHilo(frames, i)].at - frames[i].at).toBe(lineStartMs);
    }
  });
});

describe("a line holds the next turn", () => {
  /** LONG_ROUTINE with a line on every card, the deck's first line ended at once. */
  function everyCard(onSend?: (frame: Frame, answer: Answer) => void) {
    const t0 = Date.now();
    const run = setup({
      seed: LONG_ROUTINE,
      style: EVERY_CARD,
      listener: SHOWING,
      onSend: (frame, answer) => {
        openingOver(frame, answer);
        onSend?.(frame, answer);
      },
    });
    const done = run.match.start();
    return { ...run, t0, done };
  }
  const FIRST_REVEAL = moveCadenceMs + pendingMinShowMs;

  it("holds the next turn frame for an unanswered routine line until the start bound, then the cadence", async () => {
    const { match, frames, t0, done } = everyCard();
    await vi.advanceTimersByTimeAsync(FIRST_REVEAL);
    const lineAt = frames.findIndex(
      (f) => isSpoken(f) && !DECK_START.test(notifyText(f)),
    );
    expect(frames[lineAt].at - t0).toBe(FIRST_REVEAL);
    expect(notifyOf(frames[lineAt])?.urgency).toBe("low");

    await vi.advanceTimersByTimeAsync(lineStartMs + moveCadenceMs - 1);
    expect(nextHilo(frames, lineAt)).toBe(-1);
    await vi.advanceTimersByTimeAsync(1);
    expect(frames[nextHilo(frames, lineAt)].at - t0).toBe(
      FIRST_REVEAL + lineStartMs + moveCadenceMs,
    );

    match.cancel();
    await done;
  });

  it("holds the next turn frame for a started routine line until its over, however long, then the cadence", async () => {
    const { match, frames, answer, t0, done } = everyCard((frame, reply) => {
      if (isSpoken(frame) && !DECK_START.test(notifyText(frame))) {
        reply(notifyId(frame), "started");
      }
    });
    await vi.advanceTimersByTimeAsync(FIRST_REVEAL);
    const lineAt = frames.findIndex(
      (f) => isSpoken(f) && !DECK_START.test(notifyText(f)),
    );

    await vi.advanceTimersByTimeAsync(60_000);
    expect(nextHilo(frames, lineAt)).toBe(-1);
    answer(notifyId(frames[lineAt]), "over");
    await vi.advanceTimersByTimeAsync(moveCadenceMs - 1);
    expect(nextHilo(frames, lineAt)).toBe(-1);
    await vi.advanceTimersByTimeAsync(1);
    expect(frames[nextHilo(frames, lineAt)].at - t0).toBe(
      FIRST_REVEAL + 60_000 + moveCadenceMs,
    );

    match.cancel();
    await done;
  });

  it("holds the first turn for the deck's first line, unanswered, until the start bound", async () => {
    const t0 = Date.now();
    const { match, frames } = setup({ seed: LONG_ROUTINE, listener: SHOWING });
    const done = match.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(spokenAt(frames, DECK_START)).toBeGreaterThan(-1);

    await vi.advanceTimersByTimeAsync(lineStartMs + moveCadenceMs - 1);
    expect(hilos(frames)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(hiloTimes(frames, t0)).toEqual([0, lineStartMs + moveCadenceMs]);

    match.cancel();
    await done;
  });

  it("holds the first turn for the deck's first line, started, until its over", async () => {
    const t0 = Date.now();
    const { match, frames, answer } = setup({
      seed: LONG_ROUTINE,
      listener: SHOWING,
    });
    const done = match.start();
    await vi.advanceTimersByTimeAsync(0);
    const opening = notifyId(frames[spokenAt(frames, DECK_START)]);
    answer(opening, "started");

    await vi.advanceTimersByTimeAsync(30_000);
    expect(hilos(frames)).toHaveLength(1);
    answer(opening, "over");
    await vi.advanceTimersByTimeAsync(moveCadenceMs);
    expect(hiloTimes(frames, t0)).toEqual([0, 30_000 + moveCadenceMs]);

    match.cancel();
    await done;
  });

  it("with no show, keeps the routine cadence and sends each line with its reveal", async () => {
    const t0 = Date.now();
    const { match, frames } = setup({ seed: LONG_ROUTINE, style: EVERY_CARD });
    const done = match.start();
    await vi.advanceTimersByTimeAsync(7 * (moveCadenceMs + pendingMinShowMs));

    expect(hiloTimes(frames, t0)).toEqual(routineTimes(7));
    expect(revealLines(frames)).toEqual(Array(7).fill(true));
    for (const [i, frame] of frames.entries()) {
      if (frame.kind !== "hilo" || frame.hilo.drawn === undefined) continue;
      const line = frames.find((f, j) => j > i && isSpoken(f));
      expect(line?.at).toBe(frame.at);
    }

    match.cancel();
    await done;
  });
});

describe("routine cards between lines", () => {
  it.each([
    [
      "Haru's talkEvery of 3, one routine line in three",
      STYLE,
      [false, false, true, false, false, true, false],
    ],
    ["talkEvery 1, a line on every card", EVERY_CARD, Array(7).fill(true)],
  ])("on %s", async (_, style, expected) => {
    const t0 = Date.now();
    const { match, frames } = setup({
      seed: LONG_ROUTINE,
      style,
      listener: SHOWING,
      onSend: answering(),
      // So each reveal's state goes out with it.
      timing: { stateGapMs: 0 },
    });
    const done = match.start();
    await vi.advanceTimersByTimeAsync(7 * (moveCadenceMs + pendingMinShowMs));

    // Silent cards keep the cadence and the pending minimum.
    expect(hiloTimes(frames, t0)).toEqual(routineTimes(7));
    expect(revealLines(frames)).toEqual(expected);
    // A silent card still sends its view and its state.
    for (const [i, frame] of frames.entries()) {
      if (frame.kind !== "hilo" || frame.hilo.drawn === undefined) continue;
      const state = frames[i + 1];
      expect(state.kind === "message" && state.message.type).toBe("context");
    }

    match.cancel();
    await done;
  });

  it("starts the count over after a decisive turn's line", async () => {
    const { match, frames } = setup({
      seed: ROUTINE_AROUND_CLOSE,
      listener: SHOWING,
      onSend: answering(),
    });
    const done = match.start();
    await advanceUntil(() => revealLines(frames).length === 6);

    expect(turns().map((t) => t.kind)).toEqual(["close", null]);
    // Two silent cards, the close call's result, then two more silent cards
    // before the third routine card's line: the first of them would have
    // been the third routine card since the deck's first line.
    expect(revealLines(frames)).toEqual([
      false,
      false,
      true,
      false,
      false,
      true,
    ]);
    expect(frames.filter(isSpoken).map(notifyText)).toEqual([
      expect.stringMatching(DECK_START),
      expect.stringMatching(ANNOUNCEMENT),
      expect.stringMatching(BUST_LINE),
      expect.stringMatching(/: right, a streak of \d+ for /),
    ]);

    match.cancel();
    await done;
  });

  describe("the floor", () => {
    /** LONG_ROUTINE in Haru's style, on a show that ends each line as it arrives. */
    function quietShow(seed = LONG_ROUTINE) {
      const t0 = Date.now();
      const run = setup({ seed, listener: SHOWING, onSend: answering() });
      const done = run.match.start();
      const busy = (value: boolean) => run.outbox.floor(value, SHOW);
      const reveals = () =>
        run.frames.filter(
          (f) => f.kind === "hilo" && f.hilo.drawn !== undefined,
        );
      return { ...run, t0, done, busy, reveals };
    }

    it("holds a silent card's reveal while the floor is busy, then turns it at once", async () => {
      const { match, frames, t0, done, busy, reveals } = quietShow();
      // Idle talk can start 3 s after the last line ends, before the second
      // silent card turns.
      await vi.advanceTimersByTimeAsync(3_000);
      busy(true);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(hiloTimes(frames, t0)).toEqual(routineTimes(2).slice(0, 4));
      expect(reveals()).toHaveLength(1);

      busy(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(reveals()).toHaveLength(2);
      expect(reveals()[1].at - t0).toBe(13_000);
      expect(revealLines(frames)).toEqual([false, false]);

      match.cancel();
      await done;
    });

    it("holds a spoken routine card's reveal and its line while the floor is busy", async () => {
      const { match, frames, t0, done, busy, reveals } = quietShow();
      await vi.advanceTimersByTimeAsync(5_000);
      busy(true);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(hiloTimes(frames, t0)).toEqual(routineTimes(3).slice(0, 6));
      expect(frames.filter(isSpoken)).toHaveLength(1);

      busy(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(reveals()[2].at - t0).toBe(15_000);
      expect(revealLines(frames)).toEqual([false, false, true]);
      expect(frames.filter(isSpoken).at(-1)?.at).toBe(reveals()[2].at);

      match.cancel();
      await done;
    });

    it("holds a decisive call's reveal past its announcement while the floor is busy", async () => {
      const { match, frames, t0, done, busy, reveals } = quietShow(CLOSE_FIRST);
      await vi.advanceTimersByTimeAsync(moveCadenceMs);
      const announcedAt = spokenAt(frames, ANNOUNCEMENT);
      expect(announcedAt).toBeGreaterThan(-1);
      busy(true);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(reveals()).toHaveLength(0);

      busy(false);
      await vi.advanceTimersByTimeAsync(0);
      const [reveal] = reveals();
      expect(reveal.at - t0).toBe(moveCadenceMs + 10_000);
      expect(reveal.kind === "hilo" && reveal.hilo.outcome).toBe("correct");

      match.cancel();
      await done;
    });

    it("holds a decisive call's announcement while the floor is busy, its pending call showing, then sends it at once", async () => {
      const { match, frames, t0, done, busy, reveals } = quietShow(CLOSE_FIRST);
      await vi.advanceTimersByTimeAsync(100);
      expect(spokenAt(frames, DECK_START)).toBeGreaterThan(-1);
      busy(true);
      await vi.advanceTimersByTimeAsync(moveCadenceMs + 10_000);
      expect(hilos(frames).at(-1)?.pending).toBe("higher");
      expect(spokenAt(frames, ANNOUNCEMENT)).toBe(-1);
      expect(reveals()).toHaveLength(0);

      busy(false);
      await vi.advanceTimersByTimeAsync(0);
      const announced = frames[spokenAt(frames, ANNOUNCEMENT)];
      expect(announced.at - t0).toBe(moveCadenceMs + 10_100);

      match.cancel();
      await done;
    });

    it("holds a cash-out's banked frame and its line while the floor is busy, then sends them at once", async () => {
      const { match, frames, done, busy } = quietShow(POT_CASH_OUT);
      await advanceUntil(() => frames.some(isReflex));
      busy(true);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(hilos(frames).some((h) => h.outcome === "banked")).toBe(false);
      expect(spokenAt(frames, CASH_OUT_LINE)).toBe(-1);

      busy(false);
      const freedAt = Date.now();
      await vi.advanceTimersByTimeAsync(0);
      const banked = frames.find(
        (f) => f.kind === "hilo" && f.hilo.outcome === "banked",
      );
      expect(banked?.at).toBe(freedAt);
      expect(frames[spokenAt(frames, CASH_OUT_LINE)].at).toBe(freedAt);

      match.cancel();
      await done;
    });

    it("with no show, holds no reveal for a busy report", async () => {
      const t0 = Date.now();
      const { match, frames, outbox } = setup({ seed: LONG_ROUTINE });
      const done = match.start();
      outbox.floor(true, SHOW);
      await vi.advanceTimersByTimeAsync(3 * (moveCadenceMs + pendingMinShowMs));
      expect(hiloTimes(frames, t0)).toEqual(routineTimes(3));

      match.cancel();
      await done;
    });
  });

  it("turns no silent card while the line before it is being spoken", async () => {
    const THIRD = /: right, a streak of 3 for /;
    const t0 = Date.now();
    const { match, frames, answer } = setup({
      seed: LONG_ROUTINE,
      listener: SHOWING,
      onSend: (frame, reply) => {
        answering(THIRD)(frame, reply);
        if (THIRD.test(notifyText(frame))) reply(notifyId(frame), "started");
      },
    });
    const done = match.start();
    await vi.advanceTimersByTimeAsync(3 * (moveCadenceMs + pendingMinShowMs));
    const lineAt = spokenAt(frames, THIRD);
    expect(frames[lineAt].at - t0).toBe(3 * (moveCadenceMs + pendingMinShowMs));

    await vi.advanceTimersByTimeAsync(60_000);
    expect(nextHilo(frames, lineAt)).toBe(-1);
    answer(notifyId(frames[lineAt]), "over");
    await vi.advanceTimersByTimeAsync(moveCadenceMs);
    const next = frames[nextHilo(frames, lineAt)];
    expect(next.at - t0).toBe(
      3 * (moveCadenceMs + pendingMinShowMs) + 60_000 + moveCadenceMs,
    );
    expect(next.kind === "hilo" && next.hilo.pending).toBeDefined();
    expect(revealLines(frames)).toEqual([false, false, true]);

    match.cancel();
    await done;
  });
});

describe("the end of a run", () => {
  it("holds the next run's first turn frame for the cash-out line, the banked frame staying up", async () => {
    const { match, frames, answer } = setup({
      seed: POT_CASH_OUT,
      listener: SHOWING,
      onSend: answering(CASH_OUT_LINE),
    });
    const done = match.start();
    await advanceUntil(() => spokenAt(frames, CASH_OUT_LINE) > -1);
    const lineAt = spokenAt(frames, CASH_OUT_LINE);
    const line = frames[lineAt];
    const banked = frames[lineAt - 2];
    expect(banked.kind === "hilo" && banked.hilo.outcome).toBe("banked");
    expect(banked.kind === "hilo" && banked.hilo.pending).toBeUndefined();
    expect(banked.at).toBe(line.at);
    expect(notifyOf(line)).toMatchObject({
      urgency: "high",
      affectHint: "happy",
    });

    await vi.advanceTimersByTimeAsync(8_000);
    expect(nextHilo(frames, lineAt)).toBe(-1);
    answer(notifyId(line), "over");
    const answeredAt = Date.now();
    await vi.advanceTimersByTimeAsync(moveCadenceMs - 1);
    expect(nextHilo(frames, lineAt)).toBe(-1);
    await vi.advanceTimersByTimeAsync(1);
    const next = frames[nextHilo(frames, lineAt)];
    expect(next.at - answeredAt).toBe(moveCadenceMs);
    expect(next.kind === "hilo" && next.hilo).toMatchObject({
      run: 2,
      card: banked.kind === "hilo" ? banked.hilo.card : "",
      rungs: [],
      trail: [],
    });

    match.cancel();
    await done;
  });

  it("holds the next run's first turn frame for the line of a bust after a right call, its reveal staying up", async () => {
    const { match, frames, answer } = setup({
      seed: RIGHT_THEN_BUST,
      listener: SHOWING,
      onSend: answering(BUST_LINE),
    });
    const done = match.start();
    await advanceUntil(() => spokenAt(frames, BUST_LINE) > -1);
    const lineAt = spokenAt(frames, BUST_LINE);
    const line = frames[lineAt];
    const reveal = frames[lineAt - 2];
    expect(reveal.kind === "hilo" && reveal.hilo.outcome).toBe("bust");
    expect(reveal.kind === "hilo" && reveal.hilo.rungs).toHaveLength(1);
    expect(notifyOf(line)).toMatchObject({
      urgency: "high",
      affectHint: "sad",
    });

    await vi.advanceTimersByTimeAsync(8_000);
    expect(nextHilo(frames, lineAt)).toBe(-1);
    answer(notifyId(line), "over");
    const answeredAt = Date.now();
    await vi.advanceTimersByTimeAsync(moveCadenceMs);
    const next = frames[nextHilo(frames, lineAt)];
    expect(next.at - answeredAt).toBe(moveCadenceMs);
    expect(next.kind === "hilo" && next.hilo).toMatchObject({
      run: 2,
      card: reveal.kind === "hilo" ? reveal.hilo.drawn : "",
      rungs: [],
      trail: [],
    });

    match.cancel();
    await done;
  });

  it.each([
    ["on the run's first call", BUST_FIRST_CALL],
    ["after a push", BUST_AFTER_PUSH],
  ])(
    "holds the next run's first turn frame for the line of a bust before any right call, %s",
    async (_, seed) => {
      const EMPTY_BUST = /bust before any right call/;
      const { match, frames, answer } = setup({
        seed,
        listener: SHOWING,
        onSend: answering(EMPTY_BUST),
      });
      const done = match.start();
      await advanceUntil(() => hilos(frames).some((h) => h.outcome === "bust"));
      const bustAt = frames.findIndex(
        (f) => f.kind === "hilo" && f.hilo.outcome === "bust",
      );
      const bust = frames[bustAt];
      expect(bust.kind === "hilo" && bust.hilo.rungs).toEqual([]);
      // Sent with its reveal, whatever the routine count: after a push, that
      // push was a silent card.
      const line = frames.slice(bustAt).find(isSpoken)!;
      expect(notifyText(line)).toMatch(EMPTY_BUST);
      expect(notifyOf(line)?.urgency).toBe("high");
      expect(line.at).toBe(bust.at);
      expect(
        revealLines(frames)
          .slice(0, -1)
          .every((spoken) => !spoken),
      ).toBe(true);

      await vi.advanceTimersByTimeAsync(8_000);
      expect(nextHilo(frames, bustAt)).toBe(-1);
      answer(notifyId(line), "over");
      const answeredAt = Date.now();
      await vi.advanceTimersByTimeAsync(moveCadenceMs);
      const next = frames[nextHilo(frames, bustAt)];
      expect(next.at - answeredAt).toBe(moveCadenceMs);
      expect(next.kind === "hilo" && next.hilo.run).toBe(2);

      match.cancel();
      await done;
    },
  );
});

describe("the end of a deck", () => {
  it("reports the deck's totals and the seat's usage once, in the turn of the last call", async () => {
    // The rule's run, replayed on its own deck.
    const deck = createHighLow({ seed: RIGHT_THEN_BUST });
    const rule = createHighLowRulePlayer(STYLE);
    let busts = 0;
    let cashOuts = 0;
    let lastBusted = false;
    while (deck.view().status === "playing") {
      const settlement = settle(
        deck,
        (await rule.decide(deck.view(), DECIDE)).action,
      );
      if (settlement.outcome === "bust") busts++;
      if (settlement.outcome === "banked") cashOuts++;
      lastBusted = settlement.outcome === "bust";
    }

    const start = Date.now();
    const { match, frames, ends } = setup({
      seed: RIGHT_THEN_BUST,
      usage: () => ({ llmCalls: 2, tokens: 300 }),
    });
    await runToEnd(match);

    expect(ends).toHaveLength(1);
    const [end] = ends;
    expect(busts).toBeGreaterThan(0);
    expect(end.result).toEqual({
      banked: deck.view().banked,
      // Each bust or cash-out ends a run; a bust on the last call starts none.
      runs: busts + cashOuts + (lastBusted ? 0 : 1),
      busts,
      cashOuts,
      durationMs: end.at - start,
      llmCalls: 2,
      playerTokens: 300,
    });
    const last = frames.findIndex(
      (f) => f.kind === "hilo" && f.hilo.status === "over",
    );
    expect(frames[last].at).toBe(end.at);
    expect(last).toBeLessThan(end.sent);
    expect(hilos(frames).at(-1)?.banked).toBe(end.result.banked);
  });

  it("sends the end line with the last call", async () => {
    const { match, frames, ends } = setup({ seed: RIGHT_THEN_BUST });
    await runToEnd(match);

    const [end] = ends;
    const lineAt = spokenAt(frames, END_LINE);
    expect(lineAt).toBeGreaterThan(-1);
    expect(lineAt).toBeLessThan(end.sent);
    expect(frames[lineAt].at).toBe(end.at);
    expect(notifyOf(frames[lineAt])?.urgency).toBe("high");
    expect(frames.filter((f) => END_LINE.test(notifyText(f)))).toHaveLength(1);
  });

  it("ignores a cancel after the end", async () => {
    const { match, frames, ends } = setup({ seed: RIGHT_THEN_BUST });
    await runToEnd(match);
    const sent = frames.length;

    match.cancel();
    await vi.runAllTimersAsync();
    expect(frames.length).toBe(sent);
    expect(ends).toHaveLength(1);
  });
});

/** A deck run to its end on a show that leaves the end line unanswered. */
async function endedDeck() {
  const frames: Frame[] = [];
  const first = setup({
    seed: RIGHT_THEN_BUST,
    listener: SHOWING,
    frames,
    onSend: answering(END_LINE),
  });
  const done = first.match.start();
  await advanceUntil(() => first.ends.length > 0);
  await done;
  expect(first.outbox.endPending()).toBe(true);
  const endId = notifyId(frames[spokenAt(frames, END_LINE)]);
  const next = (seed = CLOSE_FIRST) =>
    setup({ seed, outbox: first.outbox, frames });
  return { frames, answer: first.answer, endId, next };
}

describe("the opening", () => {
  it("holds the deck's first line while the floor is busy, then sends it at once", async () => {
    const t0 = Date.now();
    const run = setup({ seed: LONG_ROUTINE, listener: SHOWING });
    const { frames } = run;
    run.outbox.floor(true, SHOW);
    const done = run.match.start();
    await vi.advanceTimersByTimeAsync(20_000);
    // The deck shows at once; only its line waits.
    expect(hiloTimes(frames, t0)).toEqual([0]);
    expect(frames.filter(isSpoken)).toEqual([]);

    run.outbox.floor(false, SHOW);
    await vi.advanceTimersByTimeAsync(0);
    const line = frames[spokenAt(frames, DECK_START)];
    expect(line.at - t0).toBe(20_000);

    run.match.cancel();
    await done;
  });

  it("offers the round's line first for a match created with a round, today's for none", async () => {
    const t0 = Date.now();
    const later = setup({ seed: LONG_ROUTINE, round: 3 });
    later.outbox.floor(true, SHOW);
    const doneLater = later.match.start();
    await vi.advanceTimersByTimeAsync(0);
    const line = later.frames.filter(isSpoken)[0];
    expect(notifyText(line)).toBe(
      "You still have time for one more round of High-Low, so you started round 3.",
    );
    expect(line.at).toBe(t0);
    later.match.cancel();
    await doneLater;

    const plain = setup({ seed: LONG_ROUTINE });
    plain.outbox.floor(true, SHOW);
    const donePlain = plain.match.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(notifyText(plain.frames.filter(isSpoken)[0])).toMatch(DECK_START);
    plain.match.cancel();
    await donePlain;
  });

  it("with no show, holds the deck's first line for no busy report", async () => {
    const t0 = Date.now();
    const { match, frames, outbox } = setup({ seed: LONG_ROUTINE });
    outbox.floor(true, SHOW);
    const done = match.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(frames[spokenAt(frames, DECK_START)].at).toBe(t0);

    match.cancel();
    await done;
  });

  it("sends nothing more for a cancel while the deck's first line waits for the floor", async () => {
    const run = setup({ seed: LONG_ROUTINE, listener: SHOWING });
    run.outbox.floor(true, SHOW);
    const done = run.match.start();
    await vi.advanceTimersByTimeAsync(5_000);
    const before = run.frames.length;
    run.match.cancel();
    run.outbox.floor(false, SHOW);
    await vi.runAllTimersAsync();
    await done;
    expectOnlyCanceled(run.frames.slice(before));
    expect(run.frames.some(isSpoken)).toBe(false);
  });

  it("of a second deck waits for the last deck's end line", async () => {
    const { frames, answer, endId, next } = await endedDeck();
    const second = next();
    const sent = frames.length;
    const done = second.match.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(frames.length).toBe(sent);

    answer(endId, "over");
    await vi.advanceTimersByTimeAsync(0);
    const first = frames[sent];
    expect(first.kind === "hilo" && first.hilo.rev).toBe(0);
    expect(first.at).toBe(Date.now());

    second.match.cancel();
    await done;
  });

  it("of a deck after a cancel waits for the line the canceled deck left being spoken", async () => {
    const frames: Frame[] = [];
    const first = setup({ seed: LONG_ROUTINE, listener: SHOWING, frames });
    const firstDone = first.match.start();
    await vi.advanceTimersByTimeAsync(0);
    const opening = notifyId(frames[spokenAt(frames, DECK_START)]);
    first.answer(opening, "started");
    await vi.advanceTimersByTimeAsync(5_000);
    first.match.cancel();
    await firstDone;
    expect(first.outbox.endPending()).toBe(true);

    const second = setup({ seed: CLOSE_FIRST, outbox: first.outbox, frames });
    const sent = frames.length;
    const done = second.match.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(frames.length).toBe(sent);

    first.answer(opening, "over");
    await vi.advanceTimersByTimeAsync(0);
    const opened = frames[sent];
    expect(opened.kind === "hilo" && opened.hilo.rev).toBe(0);
    expect(opened.at).toBe(Date.now());

    second.match.cancel();
    await done;
  });
});

describe("the player", () => {
  it("falls back to the rule pick when the player throws", async () => {
    const expected = await baselineHilos(CLOSE_FIRST);
    const player: HighLowPlayer = {
      decide: () => Promise.reject(new Error("upstream said sk-test-secret")),
    };
    const warn = vi.mocked(console.warn);
    const { match, frames, ends } = setup({ seed: CLOSE_FIRST, player });
    await runToEnd(match);

    expect(ends).toHaveLength(1);
    expect(hilos(frames)).toEqual(expected);
    expect(turns().every((t) => t.decision.by === "fallback")).toBe(true);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("sk-test-secret");
    expect(frames.some((f) => f.raw.includes("sk-test-secret"))).toBe(false);
  });

  it("replaces a cash-out before a right call with the rule pick", async () => {
    const expected = await baselineHilos(CLOSE_FIRST);
    const player = overridingPlayer((view) =>
      view.rungs.length === 0 ? "cash-out" : null,
    );
    const { match, frames } = setup({ seed: CLOSE_FIRST, player });
    await runToEnd(match);

    expect(hilos(frames)).toEqual(expected);
    const [first] = turns();
    expect(first.kind).toBe("close");
    expect(first.decision).toMatchObject({ action: "higher", by: "fallback" });
    const fresh = turns().filter((t) => t.view.rungs.length === 0);
    expect(fresh.every((t) => t.decision.by === "fallback")).toBe(true);
  });

  it("replaces any answer but the rule's on a routine turn", async () => {
    const expected = await baselineHilos(RIGHT_THEN_BUST);
    let replaced = 0;
    const player = overridingPlayer((view, rule) => {
      if (decisive(view, STYLE) !== null) return null;
      replaced++;
      return rule === "higher" ? "lower" : "higher";
    });
    const { match, frames } = setup({
      seed: RIGHT_THEN_BUST,
      style: EVERY_CARD,
      player,
    });
    await runToEnd(match);

    expect(replaced).toBeGreaterThan(0);
    expect(hilos(frames)).toEqual(expected);
    const routine = turns().filter((t) => t.kind === null);
    expect(routine).toHaveLength(replaced);
    expect(routine.every((t) => t.decision.by === "fallback")).toBe(true);
  });

  it("keeps a legal answer that is not the rule's on a decisive turn", async () => {
    const player = overridingPlayer((view) =>
      decisive(view, STYLE) === null ? null : "lower",
    );
    const { match, frames } = setup({ seed: CLOSE_FIRST, player });
    const done = match.start();
    await vi.advanceTimersByTimeAsync(moveCadenceMs);

    const pending = hilos(frames).find((h) => h.pending !== undefined);
    expect(pending?.pending).toBe("lower");
    await vi.advanceTimersByTimeAsync(STYLE.hesitationMs);
    expect(turns()[0].decision).toMatchObject({ action: "lower", by: "llm" });

    match.cancel();
    await done;
  });

  it("sends nothing for a decision that resolves after a cancel", async () => {
    const { player, calls } = gatedPlayer();
    const { match, frames, ends } = setup({ seed: CLOSE_FIRST, player });
    const done = match.start();
    await vi.advanceTimersByTimeAsync(moveCadenceMs);
    expect(calls).toHaveLength(1);
    const before = frames.length;

    match.cancel();
    expect(calls[0].signal.aborted).toBe(true);
    calls[0].release();
    await vi.runAllTimersAsync();
    await done;

    expectOnlyCanceled(frames.slice(before));
    expect(ends).toEqual([]);
  });
});

describe("a cancel during a wait", () => {
  async function expectCanceledRun(
    run: { match: { cancel(): void }; frames: Frame[]; ends: unknown[] },
    done: Promise<void>,
  ) {
    const before = run.frames.length;
    run.match.cancel();
    await vi.runAllTimersAsync();
    await done;
    expectOnlyCanceled(run.frames.slice(before));
    expect(run.ends).toEqual([]);
  }

  /** No frame yet: the finished deck stays on screen, so nothing is sent. */
  async function expectSilentCancel(
    run: { match: { cancel(): void }; frames: Frame[]; ends: unknown[] },
    done: Promise<void>,
  ) {
    const before = run.frames.length;
    run.match.cancel();
    await vi.runAllTimersAsync();
    await done;
    expect(run.frames.slice(before)).toEqual([]);
    expect(run.ends).toEqual([]);
  }

  it("for the last deck's end line", async () => {
    const { frames, next } = await endedDeck();
    const second = next();
    const sent = frames.length;
    const done = second.match.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(frames.length).toBe(sent);
    await expectSilentCancel(second, done);
  });

  it("for the move cadence", async () => {
    const run = setup({ seed: RIGHT_THEN_BUST });
    const done = run.match.start();
    await vi.advanceTimersByTimeAsync(moveCadenceMs / 2);
    await expectCanceledRun(run, done);
  });

  it("for the pending minimum of a routine call", async () => {
    const run = setup({ seed: RIGHT_THEN_BUST });
    const done = run.match.start();
    await vi.advanceTimersByTimeAsync(moveCadenceMs + pendingMinShowMs / 2);
    expect(hilos(run.frames).at(-1)?.pending).toBe("higher");
    await expectCanceledRun(run, done);
  });

  /** LONG_ROUTINE with a line on every card, its first routine line started at 2.2 s. */
  async function routineLineStarted() {
    const run = setup({
      seed: LONG_ROUTINE,
      style: EVERY_CARD,
      listener: SHOWING,
      onSend: (frame, answer) => {
        openingOver(frame, answer);
        if (isSpoken(frame) && !DECK_START.test(notifyText(frame))) {
          answer(notifyId(frame), "started");
        }
      },
    });
    const done = run.match.start();
    await vi.advanceTimersByTimeAsync(moveCadenceMs + pendingMinShowMs);
    const lineAt = run.frames.findIndex(
      (f) => isSpoken(f) && !DECK_START.test(notifyText(f)),
    );
    expect(lineAt).toBeGreaterThan(-1);
    return { run, done, lineAt };
  }

  it("for a started routine line", async () => {
    const { run, done, lineAt } = await routineLineStarted();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(nextHilo(run.frames, lineAt)).toBe(-1);
    await expectCanceledRun(run, done);
  });

  it("for the hold before a cash-out", async () => {
    const run = setup({ seed: POT_CASH_OUT });
    const done = run.match.start();
    await advanceUntil(() => run.frames.some(isReflex));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(hilos(run.frames).some((h) => h.outcome === "banked")).toBe(false);
    await expectCanceledRun(run, done);
  });

  it("for the hold before a call's card turns, with no show", async () => {
    const run = setup({ seed: CLOSE_FIRST });
    const done = run.match.start();
    await vi.advanceTimersByTimeAsync(moveCadenceMs + 1_000);
    const reflexAt = run.frames.findIndex(isReflex);
    expect(reflexAt).toBeGreaterThan(-1);
    expect(hilos(run.frames).at(-1)?.pending).toBe("higher");
    expect(hilos(run.frames).some((h) => h.outcome !== undefined)).toBe(false);
    await expectCanceledRun(run, done);
  });

  it("for the announcement", async () => {
    const run = setup({
      seed: CLOSE_FIRST,
      listener: SHOWING,
      onSend: openingOver,
    });
    const done = run.match.start();
    await vi.advanceTimersByTimeAsync(moveCadenceMs + 5_000);
    expect(spokenAt(run.frames, ANNOUNCEMENT)).toBeGreaterThan(-1);
    await expectCanceledRun(run, done);
  });

  it("for a run-end line", async () => {
    const run = setup({ seed: RIGHT_THEN_BUST, listener: SHOWING });
    const done = run.match.start();
    await advanceUntil(() => spokenAt(run.frames, BUST_LINE) > -1);
    const lineAt = spokenAt(run.frames, BUST_LINE);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(nextHilo(run.frames, lineAt)).toBe(-1);
    await expectCanceledRun(run, done);
  });

  it("right after a report that ends the opening's wait", async () => {
    const { frames, answer, endId, next } = await endedDeck();
    const second = next();
    const sent = frames.length;
    const done = second.match.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(frames.length).toBe(sent);
    answer(endId, "over");
    await expectSilentCancel(second, done);
  });

  it("right after a report that ends a started routine line's wait", async () => {
    const { run, done, lineAt } = await routineLineStarted();
    await vi.advanceTimersByTimeAsync(30_000);
    run.answer(notifyId(run.frames[lineAt]), "over");
    await expectCanceledRun(run, done);
    expect(hilos(run.frames.slice(lineAt)).map((h) => h.status)).toEqual([
      "canceled",
    ]);
  });

  it("right after a report that ends the announcement's wait", async () => {
    const run = setup({
      seed: CLOSE_FIRST,
      listener: SHOWING,
      onSend: openingOver,
    });
    const done = run.match.start();
    await vi.advanceTimersByTimeAsync(moveCadenceMs + 5_000);
    const announcedAt = spokenAt(run.frames, ANNOUNCEMENT);
    run.answer(notifyId(run.frames[announcedAt]), "over");
    await expectCanceledRun(run, done);
    expect(hilos(run.frames).some((h) => h.outcome !== undefined)).toBe(false);
  });

  it("right after a report that ends a run-end line's wait", async () => {
    const run = setup({ seed: RIGHT_THEN_BUST, listener: SHOWING });
    const done = run.match.start();
    await advanceUntil(() => spokenAt(run.frames, BUST_LINE) > -1);
    const lineAt = spokenAt(run.frames, BUST_LINE);
    run.answer(notifyId(run.frames[lineAt]), "over");
    await expectCanceledRun(run, done);
    expect(hilos(run.frames.slice(lineAt)).map((h) => h.status)).toEqual([
      "canceled",
    ]);
  });
});
