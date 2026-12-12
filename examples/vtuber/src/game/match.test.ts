import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HARU_PLAY_STYLE } from "../app/lib/character";
import {
  cellLabel,
  type BoardObservation,
  type Difficulty,
} from "./minesweeper/board.ts";
import { analyze } from "./minesweeper/solver.ts";
import {
  CANCELED_STATE_TEXT,
  createMatch,
  type MatchResult,
  type MatchSeat,
} from "./match.ts";
import {
  createOutbox,
  DEFAULT_OUTBOX_TIMING,
  type LineState,
  type OutboxTiming,
} from "./outbox.ts";
import type { PlayStyle } from "./play-style.ts";
import {
  certainMove,
  createRulePlayer,
  guessCandidates,
  type MinesweeperPlayer,
  type Observation,
} from "./player.ts";
import { parseGameFrame } from "./protocol.ts";
import type { GameBoardFrame, GameMessage } from "./protocol.ts";
import { GATED_TTL_MS, rankMoments } from "./salience.ts";

vi.mock("./minesweeper/solver.ts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./minesweeper/solver.ts")>();
  return { ...actual, analyze: vi.fn(actual.analyze) };
});
vi.mock("./salience.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./salience.ts")>();
  return { ...actual, rankMoments: vi.fn(actual.rankMoments) };
});

const STYLE: PlayStyle = {
  digest: "Careful.",
  riskMargin: 0.1,
  hesitationMs: 2_500,
  flagMines: true,
  skill: "expert",
  opening: "corner",
};
const FLAGS_OFF: PlayStyle = { ...STYLE, flagMines: false };

// Seeded beginner boards, as the rule player plays them from the corner.
const WIN_WITH_GUESSES = 27; // won after 3 guesses, the first one early
const WIN_NO_GUESS = 2; // won without a guess
const BOOM = 24; // lost on the third guess
// Flags off: the first turn after the opening has a proven mine, no safe
// cell and two guesses within the margin.
const FLAGS_OFF_FORCED_GUESS = 30;
// Intermediate boards as the rule player plays them with Haru's style.
// An 18-cell cascade at A11 that leaves two safe cells.
const BIG_CASCADE_NEAR_WIN = 88;
// A safe guess at K1, then a 25-cell cascade at P1 five moves later, while
// the guess's result is still held by the spoken gap.
const CASCADE_AFTER_SAFE_GUESS = 12;

const { moveCadenceMs, cascadePauseMs, lineStartMs, lineSpeakMs } =
  DEFAULT_OUTBOX_TIMING;
const OPENING_LINE = /^You started a new/;
const END_LINE = /^That board is over: /;
const ANNOUNCEMENT = /^You see no safe cell and will take /;

// The show the game follows, by identity.
const SHOW = { name: "show" };
const SHOWING = () => SHOW;

type Frame = { at: number; raw: string } & (
  | { kind: "board"; board: GameBoardFrame }
  | { kind: "message"; message: GameMessage }
);

const ZERO_USAGE = () => ({ llmCalls: 0, tokens: 0 });

function setup(options: {
  seed: number;
  player?: MinesweeperPlayer;
  style?: PlayStyle;
  usage?: MatchSeat["usage"];
  timing?: Partial<OutboxTiming>;
  outbox?: ReturnType<typeof createOutbox>;
  frames?: Frame[];
  difficulty?: Difficulty;
  listener?: () => unknown;
  /** Sees each frame as it is sent, as the show would, and may answer it. */
  onSend?: (frame: Frame, answer: Answer) => void;
}) {
  const style = options.style ?? STYLE;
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
          if (result.view.type !== "board") {
            throw new Error(`unexpected view frame: ${raw}`);
          }
          frame = { at: Date.now(), raw, kind: "board", board: result.view };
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
  const ends: { at: number; result: MatchResult; sent: number }[] = [];
  const progress: string[] = [];
  const match = createMatch({
    difficulty: options.difficulty ?? "beginner",
    seed: options.seed,
    style,
    seat: {
      player: options.player ?? createRulePlayer(style),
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

/** The show's report on a sent notify. */
type Answer = (id: string, state: LineState) => void;

/** A show that ends each gated line as it arrives, except those matching `keep`. */
const answering =
  (keep?: RegExp) =>
  (frame: Frame, answer: Answer): void => {
    if (frame.kind !== "message" || frame.message.type !== "notify") return;
    const { id, text, urgency, speak } = frame.message;
    if (speak === false || urgency !== "high" || keep?.test(text)) return;
    answer(id!, "over");
  };

/** Advances virtual time in steps until `done` holds. */
async function advanceUntil(done: () => boolean) {
  for (let ms = 0; !done(); ms += 100) {
    if (ms > 600_000) throw new Error("advanceUntil: never happened");
    await vi.advanceTimersByTimeAsync(100);
  }
}

async function runToEnd(match: { start(): Promise<void> }) {
  const done = match.start();
  await vi.runAllTimersAsync();
  await done;
}

const boards = (frames: Frame[]) =>
  frames.flatMap((f) => (f.kind === "board" ? [f.board] : []));
const notifies = (frames: Frame[]) =>
  frames.flatMap((f) =>
    f.kind === "message" && f.message.type === "notify"
      ? [{ at: f.at, message: f.message }]
      : [],
  );
const spoken = (frames: Frame[]) =>
  notifies(frames).filter((n) => n.message.speak !== false);
const isReflex = (f: Frame) =>
  f.kind === "message" &&
  f.message.type === "notify" &&
  f.message.speak === false;
const moments = () => vi.mocked(rankMoments).mock.calls.map(([m]) => m);
/** The index of the first spoken notify whose text matches, or -1. */
const spokenAt = (frames: Frame[], text: RegExp) =>
  frames.findIndex(
    (f) =>
      f.kind === "message" &&
      f.message.type === "notify" &&
      f.message.speak !== false &&
      text.test(f.message.text),
  );
const notifyOf = (frame: Frame) =>
  frame.kind === "message" && frame.message.type === "notify"
    ? frame.message
    : null;
const notifyId = (frame: Frame) => notifyOf(frame)?.id ?? "";
const notifyText = (frame: Frame) => notifyOf(frame)?.text ?? "";
const boardTimes = (frames: Frame[], from = 0) =>
  frames.flatMap((f) => (f.kind === "board" ? [f.at - from] : []));

/** Only the canceled board and the canceled state went out. */
function expectOnlyCanceled(after: Frame[]) {
  expect(after).toHaveLength(2);
  expect(after[0].kind === "board" && after[0].board.status).toBe("canceled");
  expect(after[1].kind === "message" && after[1].message).toEqual({
    type: "context",
    key: "state",
    text: CANCELED_STATE_TEXT,
  });
}

/** The rule player's run on `seed`: the board frames a correct match sends. */
async function baselineBoards(seed: number, style: PlayStyle = STYLE) {
  const { match, frames } = setup({ seed, style });
  await runToEnd(match);
  vi.mocked(rankMoments).mockClear();
  vi.mocked(analyze).mockClear();
  return boards(frames);
}

/** A player that records each observation and otherwise plays the rule pick. */
function recordingPlayer(
  style: PlayStyle = STYLE,
  override?: (
    obs: Observation<BoardObservation>,
    rule: MinesweeperPlayer,
  ) => ReturnType<MinesweeperPlayer["decide"]> | undefined,
) {
  const rule = createRulePlayer(style);
  const seen: Observation<BoardObservation>[] = [];
  const player: MinesweeperPlayer = {
    decide(obs, options) {
      seen.push(obs);
      return override?.(obs, rule) ?? rule.decide(obs, options);
    },
  };
  return { player, seen };
}

/**
 * A player whose decisions wait until the test releases them. With
 * `afterGuess`, it plays the rule pick until a forced guess has been decided
 * and gates only the turns after it.
 */
function gatedPlayer(afterGuess = false) {
  const rule = createRulePlayer(STYLE);
  const calls: { signal: AbortSignal; release: () => void }[] = [];
  let guessed = !afterGuess;
  const player: MinesweeperPlayer = {
    decide(obs, options) {
      if (!guessed) {
        guessed = isGuessTurn(obs);
        return rule.decide(obs, options);
      }
      return new Promise((resolve) => {
        calls.push({
          signal: options.signal,
          release: () => resolve(rule.decide(obs, options)),
        });
      });
    },
  };
  return { player, calls };
}

const isGuessTurn = (obs: Observation<BoardObservation>, style = STYLE) =>
  certainMove(obs.analysis, obs.view, style) === null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(analyze).mockClear();
  vi.mocked(rankMoments).mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a board run", () => {
  it("plays a seeded beginner board to the end with the rule player", async () => {
    const errors = vi.spyOn(console, "error");
    const { match, frames, ends, progress } = setup({
      seed: WIN_WITH_GUESSES,
    });
    await runToEnd(match);

    expect(ends.map((e) => e.result.outcome)).toEqual(["won"]);
    expect(boards(frames).at(-1)?.status).toBe("won");
    expect(progress.at(-1)).toMatch(/^Won: 71 of 71 safe cells open/);
    // Every frame reached the wire, so every one passed parseGameFrame.
    expect(errors).not.toHaveBeenCalled();
    for (const frame of frames) {
      expect(parseGameFrame(frame.raw).success).toBe(true);
    }
  });

  it("analyzes once per board revision", async () => {
    const { match, frames } = setup({ seed: WIN_WITH_GUESSES });
    await runToEnd(match);

    const revisions = vi
      .mocked(analyze)
      .mock.calls.map(([view]) => view.revision);
    expect(new Set(revisions).size).toBe(revisions.length);
    // One analysis per turn after the opening, one turn per move.
    const moved = new Set(
      boards(frames)
        .filter((b) => b.pending === undefined)
        .map((b) => b.rev),
    );
    expect(revisions.length).toBe(moved.size - 1);
  });

  it.each(["novice", "casual", "expert"] as const)(
    "analyzes every turn at the style's %s depth",
    async (skill) => {
      const style: PlayStyle = { ...STYLE, skill };
      const { player, seen } = recordingPlayer(style);
      const { match } = setup({ seed: WIN_NO_GUESS, style, player });
      await runToEnd(match);

      const calls = vi.mocked(analyze).mock.calls.map(([, options]) => options);
      expect(calls.length).toBeGreaterThan(0);
      for (const options of calls) expect(options).toEqual({ depth: skill });
      // What the player saw is that analysis, not an expert's.
      for (const obs of seen) {
        expect(obs.analysis).toEqual(analyze(obs.view, { depth: skill }));
      }
    },
  );

  it("guesses, and says no odds, where an expert needs no guess", async () => {
    const expert = setup({ seed: WIN_NO_GUESS });
    await runToEnd(expert.match);
    expect(expert.ends[0].result.guesses).toBe(0);
    vi.mocked(rankMoments).mockClear();

    const novice = setup({
      seed: WIN_NO_GUESS,
      style: { ...STYLE, skill: "novice" },
      timing: { spokenGapMs: 0 },
    });
    await runToEnd(novice.match);
    expect(novice.ends[0].result.guesses).toBeGreaterThan(0);
    const guesses = moments().filter((m) => m.move.kind === "guess");
    expect(guesses).toHaveLength(novice.ends[0].result.guesses);
    expect(guesses.every((m) => !m.move.exact)).toBe(true);
    const lines = spoken(novice.frames).map((n) => n.message.text);
    const told = lines.filter((text) => /saw no safe cell/.test(text));
    expect(told.length).toBeGreaterThan(0);
    for (const text of told) {
      expect(text).not.toMatch(/chance|coin flip|likely/);
    }
  });

  it("opens the centre when the style says so", async () => {
    const { match, frames } = setup({
      seed: WIN_NO_GUESS,
      style: { ...STYLE, opening: "center" },
    });
    const done = match.start();
    const first = boards(frames)[0];
    expect(first.cells[4 * 9 + 4]).toMatch(/[0-8]/);
    expect(moments()[0].move.kind).toBe("opening");
    match.cancel();
    await done;
  });
});

describe("the guess flow", () => {
  it("sends the reflex, then the pending cell, and reveals after the hold", async () => {
    const { player, seen } = recordingPlayer();
    const { match, frames } = setup({ seed: WIN_WITH_GUESSES, player });
    await runToEnd(match);

    const reflexAt = frames.findIndex(isReflex);
    expect(reflexAt).toBeGreaterThan(-1);
    const pendingAt = frames.findIndex(
      (f, i) => i > reflexAt && f.kind === "board",
    );
    const pending = frames[pendingAt];
    expect(pending.kind === "board" && pending.board.pending).toBeTruthy();
    const revealAt = frames.findIndex(
      (f, i) => i > pendingAt && f.kind === "board",
    );
    const reveal = frames[revealAt];
    expect(reveal.kind === "board" && reveal.board.pending).toBeUndefined();

    // The rule pick resolves at once, so the hold sets the reveal time.
    expect(pending.at).toBe(frames[reflexAt].at);
    expect(reveal.at - frames[reflexAt].at).toBe(STYLE.hesitationMs);

    // The result's facts come from the solver's analysis of that turn.
    const guessObs = seen.find((obs) => isGuessTurn(obs))!;
    const guess = moments().find((m) => m.move.kind === "guess")!;
    const label = pending.kind === "board" ? pending.board.pending! : "";
    const [best, next] = guessCandidates(
      guessObs.analysis,
      guessObs.view,
      STYLE.riskMargin,
    );
    expect(cellLabel(best.col, best.row)).toBe(label);
    expect(guess.move.risk).toBe(
      guessObs.analysis.risk.get(best.row * 9 + best.col),
    );
    expect(guess.move.exact).toBe(guessObs.analysis.exact);
    if (next) {
      expect(guess.move.alternative).toEqual({ col: next.col, row: next.row });
    }
  });

  it("clamps the hold to the outbox bounds", async () => {
    const { match, frames } = setup({
      seed: WIN_WITH_GUESSES,
      timing: { guessHoldMaxMs: 2_200 },
    });
    await runToEnd(match);
    const reflexAt = frames.findIndex(isReflex);
    const revealAt = frames.findIndex(
      (f, i) =>
        i > reflexAt && f.kind === "board" && f.board.pending === undefined,
    );
    expect(frames[revealAt].at - frames[reflexAt].at).toBe(2_200);
  });

  it("shows the pending cell for the minimum after a slow decision", async () => {
    const { player } = recordingPlayer(STYLE, (obs, rule) =>
      isGuessTurn(obs)
        ? new Promise((resolve) => setTimeout(resolve, 5_000)).then(() =>
            rule.decide(obs, {
              signal: new AbortController().signal,
              deadlineAt: 0,
            }),
          )
        : undefined,
    );
    const { match, frames } = setup({ seed: WIN_WITH_GUESSES, player });
    await runToEnd(match);

    const reflexAt = frames.findIndex(isReflex);
    const pending = frames.find((f, i) => i > reflexAt && f.kind === "board")!;
    const reveal = frames.find(
      (f, i) =>
        i > reflexAt && f.kind === "board" && f.board.pending === undefined,
    )!;
    expect(pending.at - frames[reflexAt].at).toBe(5_000);
    expect(reveal.at - pending.at).toBe(1_000);
  });
});

describe("publishing", () => {
  it("sends a move's board and state frames before its notify", async () => {
    const { match, frames } = setup({
      seed: WIN_WITH_GUESSES,
      timing: { spokenGapMs: 0, stateGapMs: 0, reflexGapMs: 0 },
    });
    await runToEnd(match);

    const sentAt = frames.flatMap((f, i) =>
      f.kind === "message" &&
      f.message.type === "notify" &&
      f.message.speak !== false
        ? [i]
        : [],
    );
    const announced = sentAt.filter((i) =>
      ANNOUNCEMENT.test(notifyText(frames[i])),
    );
    // The opening, three guesses and the win at least.
    expect(sentAt.length - announced.length).toBeGreaterThanOrEqual(5);
    for (const i of sentAt) {
      if (announced.includes(i)) continue;
      const [board, state] = [frames[i - 2], frames[i - 1]];
      expect(board.kind === "board" && board.board.pending).toBeUndefined();
      expect(state.kind === "message" && state.message.type).toBe("context");
    }
    // An announcement follows the pending cell it names.
    expect(announced).toHaveLength(3);
    for (const i of announced) {
      const pending = frames[i - 1];
      expect(pending.kind === "board" && pending.board.pending).toBeTruthy();
    }
  });
});

describe("guards", () => {
  it("replaces an illegal action with the rule pick", async () => {
    const expected = await baselineBoards(WIN_WITH_GUESSES);
    // A1 is the opening cell, so revealing it again is always illegal.
    const { player } = recordingPlayer(STYLE, async () => ({
      action: { type: "reveal", col: 0, row: 0 },
      reason: "again",
      by: "llm",
    }));
    const { match, frames } = setup({ seed: WIN_WITH_GUESSES, player });
    await runToEnd(match);

    expect(boards(frames)).toEqual(expected);
    const played = moments().filter((m) => m.move.kind !== "opening");
    expect(played.length).toBeGreaterThan(0);
    expect(played.every((m) => m.move.by === "fallback")).toBe(true);
  });

  it("falls back to the rule pick when the player throws", async () => {
    const expected = await baselineBoards(WIN_WITH_GUESSES);
    const player: MinesweeperPlayer = {
      decide: () => Promise.reject(new Error("upstream said sk-test-secret")),
    };
    const warn = vi.mocked(console.warn);
    const { match, frames, ends } = setup({ seed: WIN_WITH_GUESSES, player });
    await runToEnd(match);

    expect(ends).toHaveLength(1);
    expect(boards(frames)).toEqual(expected);
    expect(
      moments()
        .filter((m) => m.move.kind !== "opening")
        .every((m) => m.move.by === "fallback"),
    ).toBe(true);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("sk-test-secret");
    expect(frames.some((f) => f.raw.includes("sk-test-secret"))).toBe(false);
  });

  it("replaces a guess made while a certain move exists", async () => {
    const expected = await baselineBoards(WIN_WITH_GUESSES);
    let replaced = 0;
    const { player } = recordingPlayer(STYLE, (obs) => {
      const certain = certainMove(obs.analysis, obs.view, STYLE);
      // Any other hidden cell: a guess where a certain move exists.
      const other = [...obs.analysis.risk.keys()].find(
        (i) =>
          certain === null || i !== certain.row * obs.view.cols + certain.col,
      );
      if (certain === null || other === undefined) return undefined;
      replaced++;
      return Promise.resolve({
        action: {
          type: "reveal" as const,
          col: other % obs.view.cols,
          row: Math.floor(other / obs.view.cols),
        },
        reason: "feeling lucky",
        by: "llm" as const,
      });
    });
    const { match, frames } = setup({ seed: WIN_WITH_GUESSES, player });
    await runToEnd(match);

    expect(replaced).toBeGreaterThan(0);
    expect(boards(frames)).toEqual(expected);
    const certain = moments().filter((m) => m.move.kind === "certain");
    expect(certain).toHaveLength(replaced);
    expect(certain.every((m) => m.move.by === "fallback")).toBe(true);
  });

  it("runs a flags-off proven mine with no safe cell as a guess, and the player's pick stands", async () => {
    let picked: { col: number; row: number } | undefined;
    const { player, seen } = recordingPlayer(FLAGS_OFF, (obs) => {
      if (picked || !isGuessTurn(obs, FLAGS_OFF)) return undefined;
      // The second candidate, so the pick is not the rule's.
      const [, second] = guessCandidates(
        obs.analysis,
        obs.view,
        FLAGS_OFF.riskMargin,
      );
      picked = { col: second.col, row: second.row };
      return Promise.resolve({
        action: { type: "reveal" as const, ...picked },
        reason: "the quieter corner",
        by: "llm" as const,
      });
    });
    const { match, frames } = setup({
      seed: FLAGS_OFF_FORCED_GUESS,
      style: FLAGS_OFF,
      player,
    });
    const done = match.start();
    await vi.advanceTimersByTimeAsync(10_000);

    // The precondition the seed was chosen for.
    const turn = seen[0];
    expect(turn.analysis.mines.length).toBeGreaterThan(0);
    expect(turn.analysis.safe).toEqual([]);
    expect(
      guessCandidates(turn.analysis, turn.view, FLAGS_OFF.riskMargin).length,
    ).toBeGreaterThanOrEqual(2);
    expect(picked).toBeDefined();

    const reflexAt = frames.findIndex(isReflex);
    expect(reflexAt).toBeGreaterThan(-1);
    const pending = frames.find((f, i) => i > reflexAt && f.kind === "board");
    expect(pending?.kind === "board" && pending.board.pending).toBe(
      cellLabel(picked!.col, picked!.row),
    );
    const reveal = frames.find(
      (f, i) =>
        i > reflexAt && f.kind === "board" && f.board.pending === undefined,
    )!;
    expect(reveal.at - frames[reflexAt].at).toBe(FLAGS_OFF.hesitationMs);
    const cell =
      reveal.kind === "board"
        ? reveal.board.cells[picked!.row * 9 + picked!.col]
        : "";
    expect(cell).not.toBe(".");
    const guess = moments().find((m) => m.move.kind === "guess")!;
    expect(guess.move.by).toBe("llm");

    match.cancel();
    await done;
  });

  it("replaces a proven mine offered as a guess with the rule pick", async () => {
    let offered: number | undefined;
    const { player, seen } = recordingPlayer(FLAGS_OFF, (obs) => {
      if (offered !== undefined || !isGuessTurn(obs, FLAGS_OFF)) {
        return undefined;
      }
      offered = obs.analysis.mines[0];
      return Promise.resolve({
        action: {
          type: "reveal" as const,
          col: offered % obs.view.cols,
          row: Math.floor(offered / obs.view.cols),
        },
        reason: "a mine",
        by: "llm" as const,
      });
    });
    const { match } = setup({
      seed: FLAGS_OFF_FORCED_GUESS,
      style: FLAGS_OFF,
      player,
    });
    const done = match.start();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(offered).toBeDefined();
    expect(seen[0].analysis.mines).toContain(offered);
    const guess = moments().find((m) => m.move.kind === "guess")!;
    expect(guess.move.by).toBe("fallback");

    match.cancel();
    await done;
  });

  it("aborts an in-flight decision on cancel and sends only the canceled frames", async () => {
    const { player, calls } = gatedPlayer(true);
    const { match, frames, ends } = setup({ seed: WIN_WITH_GUESSES, player });
    const done = match.start();
    while (calls.length === 0) await vi.advanceTimersByTimeAsync(100);
    const before = frames.length;
    // The guess's result line is still held by the spoken gap.
    const guessLine = /^You saw no safe cell/;
    expect(spoken(frames).some((n) => guessLine.test(n.message.text))).toBe(
      false,
    );
    expect(moments().some((m) => m.move.kind === "guess")).toBe(true);

    match.cancel();
    expect(calls[0].signal.aborted).toBe(true);
    calls[0].release();
    await vi.runAllTimersAsync();
    await done;

    const after = frames.slice(before);
    expect(after).toHaveLength(2);
    expect(after[0].kind === "board" && after[0].board.status).toBe("canceled");
    expect(after[1].kind === "message" && after[1].message).toEqual({
      type: "context",
      key: "state",
      text: CANCELED_STATE_TEXT,
    });
    expect(ends).toEqual([]);
  });

  it("drops a decision that resolves after a cancel and a new board", async () => {
    const frames: Frame[] = [];
    const gated = gatedPlayer();
    const first = setup({
      seed: WIN_WITH_GUESSES,
      player: gated.player,
      frames,
    });
    const firstDone = first.match.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(gated.calls).toHaveLength(1);
    first.match.cancel();

    // The next board shares the process outbox.
    const second = setup({ seed: WIN_NO_GUESS, outbox: first.outbox, frames });
    const secondDone = second.match.start();
    const sent = frames.length;
    gated.calls[0].release();
    await vi.advanceTimersByTimeAsync(0);
    expect(frames.length).toBe(sent);

    await vi.runAllTimersAsync();
    await Promise.all([firstDone, secondDone]);
    expect(first.ends).toEqual([]);
    expect(second.ends.map((e) => e.result.outcome)).toEqual(["won"]);
  });
});

describe("the end of a board", () => {
  it("reports a win's stats on the final move", async () => {
    let guessTurns = 0;
    const { player } = recordingPlayer(STYLE, (obs) => {
      if (isGuessTurn(obs)) guessTurns++;
      return undefined;
    });
    const start = Date.now();
    const { match, frames, ends } = setup({
      seed: WIN_WITH_GUESSES,
      player,
      usage: () => ({ llmCalls: 3, tokens: 420 }),
    });
    await runToEnd(match);

    expect(ends).toHaveLength(1);
    const [end] = ends;
    expect(end.result).toEqual({
      outcome: "won",
      durationMs: end.at - start,
      guesses: 3,
      llmCalls: 3,
      playerTokens: 420,
    });
    expect(guessTurns).toBe(3);
    // Called in the turn of the final board frame.
    const finalBoard = frames.findIndex(
      (f) => f.kind === "board" && f.board.status === "won",
    );
    expect(frames[finalBoard].at).toBe(end.at);
  });

  it.each([
    ["without flagging", FLAGS_OFF],
    ["with flagging", STYLE],
  ])("flags every mine on the frame of a win %s", async (_, style) => {
    const { match, frames } = setup({ seed: WIN_NO_GUESS, style });
    await runToEnd(match);

    const sent = boards(frames);
    const won = sent[sent.length - 1];
    expect(won.status).toBe("won");
    expect(won.cells.match(/F/g)).toHaveLength(won.mines);
    expect(won.cells).not.toMatch(/[.*]/);
    // Only the win adds flags: until then a frame shows the player's own.
    if (!style.flagMines) {
      for (const board of sent.slice(0, -1)) {
        expect(board.cells).not.toContain("F");
      }
    }
  });

  it("adds no flags to a lost board", async () => {
    const { match, frames } = setup({ seed: BOOM, style: FLAGS_OFF });
    await runToEnd(match);

    const lost = boards(frames).at(-1);
    expect(lost?.status).toBe("lost");
    expect(lost?.cells.match(/\*/g)).toHaveLength(10);
    expect(lost?.cells).toContain(".");
    expect(lost?.cells).not.toContain("F");
  });

  it("reports a boom's stats on the final move", async () => {
    const start = Date.now();
    const { match, frames, ends } = setup({ seed: BOOM });
    await runToEnd(match);

    expect(ends).toHaveLength(1);
    const [end] = ends;
    expect(end.result).toEqual({
      outcome: "lost",
      durationMs: end.at - start,
      guesses: 3,
      llmCalls: 0,
      playerTokens: 0,
    });
    expect(boards(frames).at(-1)?.status).toBe("lost");
    expect(boards(frames).at(-1)?.cells).toContain("*");
    const boom = spoken(frames).find((n) => END_LINE.test(n.message.text));
    expect(boom?.message.urgency).toBe("high");
    expect(boom?.at).toBe(end.at);
  });

  it("ends on the final move and sends the win's line with it, past the spoken gap", async () => {
    const { match, frames, ends } = setup({ seed: WIN_WITH_GUESSES });
    await runToEnd(match);

    const [end] = ends;
    const winLine = /^That board is over: you won/;
    const sentByEnd = spoken(frames.slice(0, end.sent));
    // The seed closes the spoken gap at the win, which an urgent line ignores.
    expect(sentByEnd.some((n) => winLine.test(n.message.text))).toBe(true);
  });

  it("ignores a cancel after the end", async () => {
    const { match, frames, ends } = setup({ seed: BOOM });
    await runToEnd(match);
    const sent = frames.length;

    match.cancel();
    await vi.runAllTimersAsync();

    expect(frames.length).toBe(sent);
    expect(ends.map((e) => e.result.outcome)).toEqual(["lost"]);
  });
});

describe("the guess announcement", () => {
  it("is sent with no show between the pending cell and the reveal, which still lands the hold after the reflex", async () => {
    const { match, frames } = setup({ seed: WIN_WITH_GUESSES });
    await runToEnd(match);

    const reflexAt = frames.findIndex(isReflex);
    const pendingAt = frames.findIndex(
      (f, i) => i > reflexAt && f.kind === "board",
    );
    const pending = frames[pendingAt];
    const announcedAt = spokenAt(frames, ANNOUNCEMENT);
    const announcement = frames[announcedAt];
    const revealAt = frames.findIndex(
      (f, i) => i > pendingAt && f.kind === "board",
    );
    const reveal = frames[revealAt];
    expect(pending.kind === "board" && pending.board.pending).toBe("B4");
    expect(announcedAt).toBeGreaterThan(pendingAt);
    expect(announcedAt).toBeLessThan(revealAt);
    expect(notifyOf(announcement)).toMatchObject({
      urgency: "high",
      ttlMs: GATED_TTL_MS,
      affectHint: "nervous",
    });
    expect(notifyText(announcement)).toMatch(
      /^You see no safe cell and will take B4 /,
    );
    expect(announcement.at).toBe(pending.at);
    expect(reveal.at - frames[reflexAt].at).toBe(STYLE.hesitationMs);
  });

  it("leaves a seeded board's board frames on the timing they had with no show", async () => {
    const t0 = Date.now();
    const { match, frames } = setup({ seed: WIN_WITH_GUESSES });
    await runToEnd(match);

    expect(boardTimes(frames, t0)).toEqual([
      0, 1_200, 2_400, 4_900, 6_100, 8_600, 9_800, 12_300, 13_500, 14_700,
      15_900, 19_100, 20_300, 21_500, 22_700, 23_900, 25_100, 28_300,
    ]);
  });

  it("holds the reveal until the show reports the announcement over", async () => {
    const t0 = Date.now();
    const { match, frames, answer } = setup({
      seed: WIN_WITH_GUESSES,
      listener: SHOWING,
    });
    const done = match.start();
    await vi.advanceTimersByTimeAsync(2_400);
    const announcedAt = spokenAt(frames, ANNOUNCEMENT);
    expect(frames[announcedAt].at - t0).toBe(2_400);

    // Past the hold, and short of the announcement's start bound.
    await vi.advanceTimersByTimeAsync(lineStartMs - 1);
    expect(
      frames.slice(announcedAt + 1).filter((f) => f.kind === "board"),
    ).toEqual([]);
    answer(notifyId(frames[announcedAt]), "over");
    await vi.advanceTimersByTimeAsync(0);
    const reveal = frames.find(
      (f, i) => i > announcedAt && f.kind === "board",
    )!;
    expect(reveal.kind === "board" && reveal.board.pending).toBeUndefined();
    expect(reveal.at - t0).toBe(2_400 + lineStartMs - 1);

    match.cancel();
    await done;
  });

  it("after a started, holds the reveal past the start bound, to the speak bound at most", async () => {
    const t0 = Date.now();
    const { match, frames, answer } = setup({
      seed: WIN_WITH_GUESSES,
      listener: SHOWING,
    });
    const done = match.start();
    await vi.advanceTimersByTimeAsync(3_400);
    const announcedAt = spokenAt(frames, ANNOUNCEMENT);
    answer(notifyId(frames[announcedAt]), "started");

    const revealed = () =>
      frames.some((f, i) => i > announcedAt && f.kind === "board");
    await vi.advanceTimersByTimeAsync(lineSpeakMs - 1);
    expect(revealed()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(revealed()).toBe(true);
    expect(boardTimes(frames, t0).at(-1)).toBe(3_400 + lineSpeakMs);

    match.cancel();
    await done;
  });

  it("with a show that never answers, reveals the start bound after each announcement, and the board still ends", async () => {
    const { match, frames, ends } = setup({
      seed: WIN_WITH_GUESSES,
      listener: SHOWING,
    });
    await runToEnd(match);

    expect(ends.map((e) => e.result.outcome)).toEqual(["won"]);
    const announced = frames.flatMap((f, i) =>
      ANNOUNCEMENT.test(notifyText(f)) ? [i] : [],
    );
    expect(announced).toHaveLength(3);
    for (const i of announced) {
      const reveal = frames.find((f, j) => j > i && f.kind === "board")!;
      expect(reveal.at - frames[i].at).toBe(lineStartMs);
    }
  });
});

describe("the line before a guess", () => {
  // Seed 27 from the corner: the opening's routine line, one certain move
  // at 1.2 s, then the first guess turn at 2.4 s.
  async function openingLineStarted() {
    const t0 = Date.now();
    const run = setup({ seed: WIN_WITH_GUESSES, listener: SHOWING });
    const done = run.match.start();
    const opening = spoken(run.frames)[0].message;
    expect(opening.text).toMatch(OPENING_LINE);
    expect(opening.urgency).toBe("low");
    run.answer(opening.id!, "started");
    const guessBegun = () =>
      run.frames.some(
        (f) =>
          isReflex(f) ||
          (f.kind === "board" && f.board.pending !== undefined) ||
          ANNOUNCEMENT.test(notifyText(f)),
      );
    return { ...run, t0, done, opening, guessBegun };
  }

  it("keeps the certain moves' cadence, and begins the guess turn once that line is over", async () => {
    const { match, frames, answer, t0, done, opening, guessBegun } =
      await openingLineStarted();
    await vi.advanceTimersByTimeAsync(7_400);
    expect(boardTimes(frames, t0)).toEqual([0, 1_200]);
    expect(guessBegun()).toBe(false);

    answer(opening.id!, "over");
    await vi.advanceTimersByTimeAsync(0);
    const reflexAt = frames.findIndex(isReflex);
    const announcedAt = spokenAt(frames, ANNOUNCEMENT);
    expect(frames[reflexAt].at - t0).toBe(7_400);
    expect(frames[announcedAt - 1].kind === "board").toBe(true);
    expect(frames[announcedAt - 1].at - t0).toBe(7_400);
    expect(frames[announcedAt].at - t0).toBe(7_400);

    match.cancel();
    await done;
  });

  it("begins the guess turn the speak bound after the report when no over comes", async () => {
    const { match, frames, t0, done, guessBegun } = await openingLineStarted();
    await vi.advanceTimersByTimeAsync(lineSpeakMs - 1);
    expect(boardTimes(frames, t0)).toEqual([0, 1_200]);
    expect(guessBegun()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(frames[frames.findIndex(isReflex)].at - t0).toBe(lineSpeakMs);
    expect(frames[spokenAt(frames, ANNOUNCEMENT)].at - t0).toBe(lineSpeakMs);

    match.cancel();
    await done;
  });

  it("is not waited for when it was sent but not started as the turn begins", async () => {
    const t0 = Date.now();
    const { match, frames } = setup({
      seed: WIN_WITH_GUESSES,
      listener: SHOWING,
    });
    const done = match.start();
    expect(spokenAt(frames, OPENING_LINE)).toBeGreaterThan(-1);
    await vi.advanceTimersByTimeAsync(2_400);
    expect(frames[frames.findIndex(isReflex)].at - t0).toBe(2_400);
    expect(frames[spokenAt(frames, ANNOUNCEMENT)].at - t0).toBe(2_400);

    match.cancel();
    await done;
  });

  it("is not waited for when it starts while the guess decision is out", async () => {
    const t0 = Date.now();
    const { player, calls } = gatedPlayer();
    const { match, frames, answer } = setup({
      seed: WIN_WITH_GUESSES,
      listener: SHOWING,
      player,
    });
    const done = match.start();
    const opening = spoken(frames)[0].message;
    await vi.advanceTimersByTimeAsync(1_200);
    calls[0].release(); // the certain move
    await vi.advanceTimersByTimeAsync(1_200);
    expect(calls).toHaveLength(2);
    expect(frames[frames.findIndex(isReflex)].at - t0).toBe(2_400);

    await vi.advanceTimersByTimeAsync(1_000);
    answer(opening.id!, "started");
    const sent = frames.length;
    calls[1].release();
    await vi.advanceTimersByTimeAsync(0);
    const [pending, announcement] = frames.slice(sent);
    expect(pending.kind === "board" && pending.board.pending).toBeTruthy();
    expect(pending.at - t0).toBe(3_400);
    expect(ANNOUNCEMENT.test(notifyText(announcement))).toBe(true);
    expect(announcement.at - t0).toBe(3_400);

    match.cancel();
    await done;
  });
});

describe("a big cascade", () => {
  const intermediate = {
    difficulty: "intermediate" as const,
    style: HARU_PLAY_STYLE,
    listener: SHOWING,
  };

  it("holds the next move for its line, then the cadence and the cascade pause", async () => {
    const named = /cleared 18 cells at once/;
    const { match, frames, answer, ends } = setup({
      seed: BIG_CASCADE_NEAR_WIN,
      ...intermediate,
      onSend: answering(named),
    });
    const done = match.start();
    await advanceUntil(() => spokenAt(frames, named) > -1);
    const lineAt = spokenAt(frames, named);
    const line = frames[lineAt];
    // One line names the cascade and the near win, sent with the move.
    expect(notifyText(line)).toMatch(
      /^You opened A11 .*only 2 safe cells left/,
    );
    expect(
      spoken(frames).filter((n) => /close to winning/.test(n.message.text)),
    ).toHaveLength(1);
    expect(frames[lineAt - 2].kind === "board" && frames[lineAt - 2].at).toBe(
      line.at,
    );

    await vi.advanceTimersByTimeAsync(line.at + 8_000 - Date.now());
    expect(boardTimes(frames.slice(lineAt))).toEqual([]);
    answer(notifyId(line), "over");
    const answeredAt = Date.now();
    await vi.advanceTimersByTimeAsync(moveCadenceMs + cascadePauseMs - 1);
    expect(boardTimes(frames.slice(lineAt))).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(boardTimes(frames.slice(lineAt), answeredAt)).toEqual([
      moveCadenceMs + cascadePauseMs,
    ]);

    await vi.runAllTimersAsync();
    await done;
    expect(ends.map((e) => e.result.outcome)).toEqual(["won"]);
  });

  it("drops a guess's result still held by the spoken gap and sends its own line with the move", async () => {
    const named = /cleared 25 cells at once/;
    const result = /^You saw no safe cell and took K1 /;
    const { match, frames, answer, ends } = setup({
      seed: CASCADE_AFTER_SAFE_GUESS,
      ...intermediate,
      onSend: answering(named),
    });
    const done = match.start();
    await advanceUntil(() => spokenAt(frames, named) > -1);
    const lineAt = spokenAt(frames, named);
    const line = frames[lineAt];
    // The precondition: the safe guess's result was offered and is unsent.
    const guess = moments().find((m) => m.move.kind === "guess")!;
    expect(
      guess.events.some(
        (e) => e.type === "opened" && cellLabel(e.col, e.row) === "K1",
      ),
    ).toBe(true);
    expect(spokenAt(frames, result)).toBe(-1);
    expect(notifyText(line)).toMatch(/^You opened P1 /);
    expect(frames[lineAt - 2].kind === "board" && frames[lineAt - 2].at).toBe(
      line.at,
    );

    await vi.advanceTimersByTimeAsync(line.at + 5_000 - Date.now());
    expect(boardTimes(frames.slice(lineAt))).toEqual([]);
    answer(notifyId(line), "over");
    const answeredAt = Date.now();
    await vi.advanceTimersByTimeAsync(moveCadenceMs + cascadePauseMs);
    expect(boardTimes(frames.slice(lineAt), answeredAt)).toEqual([
      moveCadenceMs + cascadePauseMs,
    ]);

    await vi.runAllTimersAsync();
    await done;
    expect(ends.map((e) => e.result.outcome)).toEqual(["won"]);
    expect(spokenAt(frames, result)).toBe(-1);
  });

  it.each([
    ["unanswered", false],
    ["being spoken", true],
  ])(
    "leaves certain moves undelayed while a safe result's line is %s",
    async (_, speaking) => {
      const t0 = Date.now();
      const baseline = setup({
        seed: BIG_CASCADE_NEAR_WIN,
        difficulty: "intermediate",
        style: HARU_PLAY_STYLE,
      });
      await runToEnd(baseline.match);
      const expected = boardTimes(baseline.frames, t0);

      const t1 = Date.now();
      const gated = answering();
      const { match, frames } = setup({
        seed: BIG_CASCADE_NEAR_WIN,
        ...intermediate,
        onSend: (frame, answer) => {
          gated(frame, answer);
          const notify = notifyOf(frame);
          if (
            speaking &&
            notify &&
            notify.speak !== false &&
            notify.urgency !== "high"
          ) {
            answer(notify.id!, "started");
          }
        },
      });
      await runToEnd(match);

      // The precondition: a safe result's line, followed by certain moves.
      const resultAt = spokenAt(
        frames,
        /^You saw no safe cell and took .*: safe\.$/,
      );
      expect(resultAt).toBeGreaterThan(-1);
      expect(boardTimes(frames.slice(resultAt)).length).toBeGreaterThan(1);
      expect(boardTimes(frames, t1)).toEqual(expected);
    },
  );
});

/** A board run to its end on a show that leaves the end line unanswered. */
async function endedBoard() {
  const frames: Frame[] = [];
  const first = setup({
    seed: WIN_NO_GUESS,
    listener: SHOWING,
    frames,
    onSend: answering(END_LINE),
  });
  const done = first.match.start();
  await advanceUntil(() => first.ends.length > 0);
  await done;
  expect(first.outbox.endPending()).toBe(true);
  const endLine = frames[spokenAt(frames, END_LINE)];
  const next = (seed = WIN_WITH_GUESSES) =>
    setup({ seed, outbox: first.outbox, frames });
  return { frames, answer: first.answer, endId: notifyId(endLine), next };
}

describe("the opening", () => {
  it("waits for the last board's end line before the first board frame", async () => {
    const { frames, answer, endId, next } = await endedBoard();
    const second = next();
    const sent = frames.length;
    const done = second.match.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(frames.length).toBe(sent);

    answer(endId, "over");
    await vi.advanceTimersByTimeAsync(0);
    const first = frames[sent];
    expect(first.kind === "board" && first.board.rev).toBe(1);
    expect(first.at).toBe(Date.now());

    second.match.cancel();
    await done;
  });

  it("is applied in the turn of start() with no end line pending", async () => {
    const frames: Frame[] = [];
    const first = setup({
      seed: WIN_NO_GUESS,
      listener: SHOWING,
      frames,
      onSend: answering(),
    });
    await runToEnd(first.match);
    expect(first.outbox.endPending()).toBe(false);

    const second = setup({
      seed: WIN_WITH_GUESSES,
      outbox: first.outbox,
      frames,
    });
    const sent = frames.length;
    const done = second.match.start();
    expect(frames[sent].kind === "board" && frames[sent].board.rev).toBe(1);

    second.match.cancel();
    await done;
  });

  it("of a replacement board still waits for an earlier board's end line", async () => {
    const { frames, answer, endId, next } = await endedBoard();
    const canceled = next();
    const canceledDone = canceled.match.start();
    await vi.advanceTimersByTimeAsync(1_000);
    canceled.match.cancel();

    const replacement = next(BOOM);
    const sent = frames.length;
    const done = replacement.match.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(boardTimes(frames.slice(sent))).toEqual([]);
    answer(endId, "over");
    await vi.advanceTimersByTimeAsync(0);
    const opened = boards(frames.slice(sent));
    expect(opened.map((b) => b.rev)).toEqual([1]);
    expect(boardTimes(frames.slice(sent))).toEqual([Date.now()]);

    replacement.match.cancel();
    await Promise.all([canceledDone, done]);
  });

  it("of a replacement board is applied at once with no end line pending", async () => {
    const frames: Frame[] = [];
    const first = setup({
      seed: WIN_WITH_GUESSES,
      listener: SHOWING,
      frames,
    });
    const firstDone = first.match.start();
    await vi.advanceTimersByTimeAsync(3_400); // in the announcement's wait
    first.match.cancel();

    const second = setup({ seed: WIN_NO_GUESS, outbox: first.outbox, frames });
    const sent = frames.length;
    const done = second.match.start();
    expect(frames[sent].kind === "board" && frames[sent].board.rev).toBe(1);
    expect(frames[sent].at).toBe(Date.now());

    second.match.cancel();
    await Promise.all([firstDone, done]);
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

  /** No move yet: the finished board stays on screen, so nothing is sent. */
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

  it("for the last board's end line", async () => {
    const { frames, next } = await endedBoard();
    const second = next();
    const sent = frames.length;
    const done = second.match.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(frames.length).toBe(sent);
    await expectSilentCancel(second, done);
  });

  it("for the line she is speaking before a guess", async () => {
    const run = setup({ seed: WIN_WITH_GUESSES, listener: SHOWING });
    const done = run.match.start();
    run.answer(
      notifyId(run.frames[spokenAt(run.frames, OPENING_LINE)]),
      "started",
    );
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run.frames.some(isReflex)).toBe(false);
    await expectCanceledRun(run, done);
  });

  it("for the guess announcement", async () => {
    const run = setup({ seed: WIN_WITH_GUESSES, listener: SHOWING });
    const done = run.match.start();
    await vi.advanceTimersByTimeAsync(2_400 + 5_000);
    expect(spokenAt(run.frames, ANNOUNCEMENT)).toBeGreaterThan(-1);
    await expectCanceledRun(run, done);
  });

  it("for a big cascade's line", async () => {
    const named = /cleared \d+ cells at once/;
    const run = setup({
      seed: WIN_WITH_GUESSES,
      listener: SHOWING,
      onSend: answering(named),
    });
    const done = run.match.start();
    await advanceUntil(() => spokenAt(run.frames, named) > -1);
    const lineAt = spokenAt(run.frames, named);
    // Past the cadence and the cascade pause, so this is the line's wait.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(boardTimes(run.frames.slice(lineAt))).toEqual([]);
    await expectCanceledRun(run, done);
  });

  it("right after a report that ends the opening's wait", async () => {
    const { frames, answer, endId, next } = await endedBoard();
    const second = next();
    const sent = frames.length;
    const done = second.match.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(frames.length).toBe(sent);
    answer(endId, "over");
    await expectSilentCancel(second, done);
  });

  it("right after a report that ends the wait before a guess", async () => {
    const run = setup({ seed: WIN_WITH_GUESSES, listener: SHOWING });
    const done = run.match.start();
    const openingId = notifyId(run.frames[spokenAt(run.frames, OPENING_LINE)]);
    run.answer(openingId, "started");
    await vi.advanceTimersByTimeAsync(5_000);
    run.answer(openingId, "over");
    await expectCanceledRun(run, done);
    expect(run.frames.some(isReflex)).toBe(false);
    expect(spokenAt(run.frames, ANNOUNCEMENT)).toBe(-1);
  });
});
