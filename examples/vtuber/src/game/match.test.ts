import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cellLabel, type BoardObservation } from "./minesweeper/board.ts";
import { analyze } from "./minesweeper/solver.ts";
import {
  CANCELED_STATE_TEXT,
  createMatch,
  type MatchResult,
  type MatchSeat,
} from "./match.ts";
import { createOutbox, type OutboxTiming } from "./outbox.ts";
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
import { rankMoments } from "./salience.ts";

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
}) {
  const style = options.style ?? STYLE;
  const frames = options.frames ?? [];
  const outbox =
    options.outbox ??
    createOutbox({
      send: (raw) => {
        const result = parseGameFrame(raw);
        if (!result.success) throw new Error(`invalid frame: ${raw}`);
        frames.push(
          "board" in result
            ? { at: Date.now(), raw, kind: "board", board: result.board }
            : { at: Date.now(), raw, kind: "message", message: result.message },
        );
      },
      now: () => Date.now(),
      newId: (() => {
        let n = 0;
        return () => `n${++n}`;
      })(),
      timing: options.timing,
    });
  const ends: { at: number; result: MatchResult; sent: number }[] = [];
  const progress: string[] = [];
  const match = createMatch({
    difficulty: "beginner",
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
  return { match, outbox, frames, ends, progress };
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
      timing: { spokenGapMs: 0, highGapMs: 0 },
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
      timing: { spokenGapMs: 0, highGapMs: 0, stateGapMs: 0, reflexGapMs: 0 },
    });
    await runToEnd(match);

    const spokenAt = frames.flatMap((f, i) =>
      f.kind === "message" &&
      f.message.type === "notify" &&
      f.message.speak !== false
        ? [i]
        : [],
    );
    // The opening, three guesses and the win at least.
    expect(spokenAt.length).toBeGreaterThanOrEqual(5);
    for (const i of spokenAt) {
      const [board, state] = [frames[i - 2], frames[i - 1]];
      expect(board.kind === "board" && board.board.pending).toBeUndefined();
      expect(state.kind === "message" && state.message.type).toBe("context");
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
    const boom = spoken(frames).find((n) => n.message.urgency === "high");
    expect(boom?.message.text).toMatch(/^That board is over: /);
  });

  it("ends on the final move while the win's line is still held, then sends it", async () => {
    const { match, frames, ends } = setup({ seed: WIN_WITH_GUESSES });
    await runToEnd(match);

    const [end] = ends;
    const winLine = /^That board is over: you won/;
    const sentByEnd = spoken(frames.slice(0, end.sent));
    // The precondition the seed was chosen for: the gap was closed at the win.
    expect(sentByEnd.some((n) => winLine.test(n.message.text))).toBe(false);
    const win = spoken(frames).find((n) => winLine.test(n.message.text));
    expect(win).toBeDefined();
    expect(win!.at).toBeGreaterThan(end.at);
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
