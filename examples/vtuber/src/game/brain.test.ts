import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  A2A_TASK_NOT_CANCELABLE,
  A2A_TASK_NOT_FOUND,
  A2A_VERSION_NOT_SUPPORTED,
  JSONRPC_INVALID_PARAMS,
  JSONRPC_METHOD_NOT_FOUND,
  JSONRPC_PARSE_ERROR,
  parseAgentCard,
  parseTask,
  textOfMessage,
  type A2APart,
  type A2ATask,
  type A2ATaskState,
  type JsonRpcResponse,
} from "./a2a";
import { HARU_HIGH_LOW_STYLE, HARU_PLAY_STYLE } from "../app/lib/character";
import { createGameBrain, type GameModule, type GameRunContext } from "./brain";
import { HIGH_LOW_CALLS } from "./high-low/deck";
import { createHighLowGame } from "./high-low/game";
import { CANCELED_DECK_STATE_TEXT, type HighLowSeat } from "./high-low/match";
import { createHighLowRulePlayer, type HighLowPlayer } from "./high-low/player";
import type { HighLowStyle } from "./high-low/style";
import { CANCELED_STATE_TEXT, type MatchSeat } from "./match";
import { createMinesweeperGame } from "./minesweeper/game";
import type { PlayStyle } from "./play-style";
import { createRulePlayer, type MinesweeperPlayer } from "./player";
import type { OutboxTiming } from "./outbox";
import { parseGameFrame } from "./protocol";
import type {
  GameBoardFrame,
  GameHiLoFrame,
  GameMessage,
  GameNotifyMessage,
} from "./protocol";
import { GATED_TTL_MS } from "./salience";
import { WAITED_TTL_MS } from "./lines";

const STYLE: PlayStyle = {
  digest: "Careful.",
  riskMargin: 0.1,
  hesitationMs: 2_500,
  flagMines: true,
  skill: "expert",
  opening: "corner",
};

// Seeded beginner boards as the rule player plays them with STYLE (see
// match.test.ts): a win after three guesses, and a boom.
const WIN = 27;
const BOOM = 24;

// A seeded deck as the rule player plays it in Haru's style (see
// high-low/match.test.ts); any deck runs to its last call.
const DECK = 3;
const DECK_STYLE: HighLowStyle = HARU_HIGH_LOW_STYLE;

const WIN_LINE = /^That board is over: you won/;
const END_LINE = /^That board is over: /;
const DECK_END_LINE = /^That deck is over: /;
const ANNOUNCEMENT = /^You see no safe cell and will take /;

// A show that has declared itself and owns the waits; it reports nothing
// unless a test answers for it.
const SHOW = { show: "running" };
const OTHER = { show: "another" };

/** Never decides; rejects once the match aborts it. */
function stuckSeat(signals: AbortSignal[] = []): MatchSeat {
  const player: MinesweeperPlayer = {
    decide: (_obs, { signal }) =>
      new Promise((_resolve, reject) => {
        signals.push(signal);
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  };
  return { player, usage: () => ({ llmCalls: 0, tokens: 0 }) };
}

/** Never calls; rejects once the deck aborts it. */
function stuckDeckSeat(): HighLowSeat {
  const player: HighLowPlayer = {
    decide: (_view, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  };
  return { player, usage: () => ({ llmCalls: 0, tokens: 0 }) };
}

type Frame =
  | { kind: "board"; board: GameBoardFrame }
  | { kind: "hilo"; hilo: GameHiLoFrame }
  | { kind: "message"; message: GameMessage };

function setup(
  options: {
    seeds?: number[];
    seats?: Array<(style: PlayStyle) => MatchSeat>;
    deckSeats?: Array<(style: HighLowStyle) => HighLowSeat>;
    timing?: Partial<OutboxTiming>;
    listener?: () => unknown;
  } = {},
) {
  let counter = 0;
  const seeds = [...(options.seeds ?? [WIN])];
  const seats = [...(options.seats ?? [])];
  const deckSeats = [...(options.deckSeats ?? [])];
  const styles: PlayStyle[] = [];
  const deckStyles: HighLowStyle[] = [];
  const frames: Frame[] = [];
  const brain = createGameBrain({
    timing: options.timing,
    listener: options.listener,
    now: () => Date.now(),
    newTaskId: () => `task-${++counter}`,
    newSeed: () => seeds.shift() ?? WIN,
    games: [
      createMinesweeperGame({
        createSeat: (style) => {
          styles.push(style);
          const seat = seats.shift();
          if (seat) return seat(style);
          return {
            player: createRulePlayer(style),
            usage: () => ({ llmCalls: 2, tokens: 345 }),
          };
        },
      }),
      createHighLowGame({
        createSeat: (style) => {
          deckStyles.push(style);
          const seat = deckSeats.shift();
          if (seat) return seat(style);
          return {
            player: createHighLowRulePlayer(style),
            usage: () => ({ llmCalls: 3, tokens: 456 }),
          };
        },
      }),
    ],
    send: (raw) => {
      const parsed = parseGameFrame(raw);
      if (!parsed.success) throw new Error(`invalid frame: ${raw}`);
      if ("view" in parsed) {
        if (parsed.view.type === "board") {
          frames.push({ kind: "board", board: parsed.view });
        } else {
          frames.push({ kind: "hilo", hilo: parsed.view });
        }
      } else {
        frames.push({ kind: "message", message: parsed.message });
      }
    },
  });
  brains.push(brain);
  let rpcId = 0;
  const call = (method: string, params?: unknown, version = "1.0") =>
    brain.handleRpc(
      JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
      version,
    );
  const sendParts = (parts: A2APart[]) =>
    call("SendMessage", {
      message: { messageId: `m${rpcId + 1}`, role: "ROLE_USER", parts },
    });
  const send = (text: string, style: unknown = STYLE) =>
    sendParts([{ text }, { data: style }]);
  const startDeck = (style: unknown = DECK_STYLE) =>
    send("start high-low", style);
  return {
    brain,
    frames,
    styles,
    deckStyles,
    call,
    send,
    sendParts,
    startDeck,
  };
}

const brains: ReturnType<typeof createGameBrain>[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  for (const brain of brains.splice(0)) brain.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function resultOf(response: JsonRpcResponse): unknown {
  if (!("result" in response)) throw new Error("expected a result");
  return response.result;
}

function codeOf(response: JsonRpcResponse): number {
  if (!("error" in response)) throw new Error("expected an error");
  return response.error.code;
}

function taskOf(response: JsonRpcResponse): A2ATask {
  const result = resultOf(response) as { task?: unknown } | undefined;
  const parsed = parseTask(result && "task" in result ? result.task : result);
  if (!parsed.success) throw new Error(parsed.reason);
  return parsed.task;
}

const statusText = (task: A2ATask) =>
  task.status.message ? textOfMessage(task.status.message) : "";
const boards = (frames: Frame[]) =>
  frames.flatMap((f) => (f.kind === "board" ? [f.board] : []));
const hilos = (frames: Frame[]) =>
  frames.flatMap((f) => (f.kind === "hilo" ? [f.hilo] : []));
const spokenTexts = (frames: Frame[]) =>
  frames.flatMap((f) =>
    f.kind === "message" &&
    f.message.type === "notify" &&
    f.message.speak !== false
      ? [f.message.text]
      : [],
  );

/** The gated notifies sent, in order: the lines the game waits for. */
const gated = (frames: Frame[]): GameNotifyMessage[] =>
  frames.flatMap((f) =>
    f.kind === "message" &&
    f.message.type === "notify" &&
    f.message.speak !== false &&
    (f.message.ttlMs === GATED_TTL_MS || f.message.ttlMs === WAITED_TTL_MS)
      ? [f.message]
      : [],
  );
/** The board frames sent after the notify with `id`. */
const boardsAfter = (frames: Frame[], id: string) =>
  boards(
    frames.slice(
      frames.findIndex(
        (f) =>
          f.kind === "message" &&
          f.message.type === "notify" &&
          f.message.id === id,
      ) + 1,
    ),
  );

/** Steps timer by timer until `check` holds. */
async function stepUntil(check: () => boolean) {
  for (let step = 0; step < 10_000; step += 1) {
    if (check()) return;
    await vi.advanceTimersToNextTimerAsync();
  }
  throw new Error("never reached");
}

/** Plays until a board after `frames[from]` ends. */
async function playToEnd(frames: Frame[], from = 0) {
  for (let step = 0; step < 10_000; step += 1) {
    const ended = boards(frames.slice(from)).some(
      (b) => b.status === "won" || b.status === "lost",
    );
    if (ended) {
      return;
    }
    await vi.advanceTimersToNextTimerAsync();
  }
  throw new Error("the board did not end");
}

/** Plays until a deck after `frames[from]` ends. */
async function playDeckToEnd(frames: Frame[], from = 0) {
  await stepUntil(() =>
    hilos(frames.slice(from)).some((h) => h.status === "over"),
  );
}

describe("starting a board", () => {
  it("starts a working task and builds the seat from the play-style data part", () => {
    const { send, styles, frames } = setup();
    const task = taskOf(
      send("start board beginner", { ...STYLE, extra: "ignored" }),
    );
    expect(task.id).toBe("task-1");
    expect(task.status.state).toBe("TASK_STATE_WORKING");
    expect(styles).toEqual([STYLE]);
    // The opening click is published before SendMessage returns.
    expect(boards(frames)[0]).toMatchObject({
      cols: 9,
      rows: 9,
      mines: 10,
      status: "playing",
    });
  });

  it("starts an intermediate board, ignoring case and outer spaces", () => {
    const { send, frames } = setup();
    const task = taskOf(send("  Start Board Intermediate "));
    expect(task.status.state).toBe("TASK_STATE_WORKING");
    expect(boards(frames)[0]).toMatchObject({ cols: 16, rows: 16, mines: 40 });
  });

  it("shows progress in the status message as the board plays", async () => {
    const { send, call } = setup();
    const { id } = taskOf(send("start board beginner"));
    await vi.advanceTimersByTimeAsync(5_000);
    const task = taskOf(call("GetTask", { id }));
    expect(task.status.state).toBe("TASK_STATE_WORKING");
    expect(statusText(task)).toMatch(/^Playing: \d+ of 71 safe cells open/);
  });

  it("rejects a start with no data part, naming the command and the part", () => {
    const { sendParts, styles, frames } = setup();
    const task = taskOf(sendParts([{ text: "start board beginner" }]));
    expect(task.status.state).toBe("TASK_STATE_REJECTED");
    expect(statusText(task)).toContain('"start board"');
    expect(statusText(task)).toContain("play-style data part");
    expect(styles).toEqual([]);
    expect(frames).toEqual([]);
  });

  it("rejects a start with two data parts", () => {
    const { sendParts, styles } = setup();
    const task = taskOf(
      sendParts([
        { text: "start board beginner" },
        { data: STYLE },
        { data: STYLE },
      ]),
    );
    expect(task.status.state).toBe("TASK_STATE_REJECTED");
    expect(statusText(task)).toContain("play-style data part");
    expect(styles).toEqual([]);
  });

  it("rejects a malformed play style with its reason", () => {
    const { send, styles, frames } = setup();
    const task = taskOf(
      send("start board beginner", { ...STYLE, riskMargin: 0.5 }),
    );
    expect(task.status.state).toBe("TASK_STATE_REJECTED");
    expect(statusText(task)).toContain("play-style data part");
    expect(statusText(task)).toContain("riskMargin");
    expect(styles).toEqual([]);
    expect(frames).toEqual([]);
  });

  it("rejects an unknown difficulty and an unknown command", () => {
    const { send, styles } = setup();
    for (const text of ["start board expert", "start level 1", "dance"]) {
      const task = taskOf(send(text));
      expect(task.status.state).toBe("TASK_STATE_REJECTED");
      expect(statusText(task)).toContain("start board beginner");
    }
    expect(styles).toEqual([]);
  });

  it("leaves no task behind when the seat throws, and the next start works", () => {
    const { send, call } = setup({
      seats: [
        () => {
          throw new Error("seat failed");
        },
      ],
    });
    expect(() => send("start board beginner")).toThrow("seat failed");
    expect(codeOf(call("GetTask", { id: "task-1" }))).toBe(A2A_TASK_NOT_FOUND);
    const task = taskOf(send("start board beginner"));
    expect(task.id).toBe("task-2");
    expect(task.status.state).toBe("TASK_STATE_WORKING");
  });

  it("rejects a second start while a board runs", () => {
    const { send, styles } = setup();
    send("start board beginner");
    const task = taskOf(send("start board intermediate"));
    expect(task.status.state).toBe("TASK_STATE_REJECTED");
    expect(statusText(task)).toContain("already");
    expect(styles).toHaveLength(1);
  });
});

describe("the end of a board", () => {
  it("completes a win on the final move, with the result in the artifact and its line sent at once", async () => {
    const { send, call, frames } = setup({ seeds: [WIN] });
    const start = Date.now();
    const { id } = taskOf(send("start board beginner"));
    await playToEnd(frames);

    expect(boards(frames).at(-1)?.status).toBe("won");
    const task = taskOf(call("GetTask", { id }));
    expect(task.status.state).toBe("TASK_STATE_COMPLETED");
    expect(statusText(task)).toBe("Board won");
    expect(task.artifacts).toHaveLength(1);
    const [artifact] = task.artifacts!;
    expect(artifact.name).toBe("board-result");
    expect(artifact.parts[0].text).toMatch(
      /^Won the beginner board in \d+ s with 3 guesses$/,
    );
    expect(artifact.parts[1].data).toEqual({
      outcome: "won",
      durationMs: Date.now() - start,
      guesses: 3,
      llmCalls: 2,
      playerTokens: 345,
    });
    // Urgent, so the spoken gap that held it once no longer does.
    expect(spokenTexts(frames).some((t) => WIN_LINE.test(t))).toBe(true);
  });

  it("completes a loss on the final move with the outcome in the artifact", async () => {
    const { send, call, frames } = setup({ seeds: [BOOM] });
    const { id } = taskOf(send("start board beginner"));
    await playToEnd(frames);

    expect(boards(frames).at(-1)?.status).toBe("lost");
    const task = taskOf(call("GetTask", { id }));
    expect(task.status.state).toBe("TASK_STATE_COMPLETED");
    expect(statusText(task)).toBe("Board lost");
    expect(task.artifacts?.[0].parts[0].text).toMatch(/^Hit a mine/);
    expect(task.artifacts?.[0].parts[1].data).toMatchObject({
      outcome: "lost",
      guesses: 3,
    });
  });

  it("answers CancelTask on a completed board with -32002 and keeps its artifact", async () => {
    const { send, call, frames } = setup();
    const { id } = taskOf(send("start board beginner"));
    await playToEnd(frames);
    const sent = frames.length;

    expect(codeOf(call("CancelTask", { id }))).toBe(A2A_TASK_NOT_CANCELABLE);
    const task = taskOf(call("GetTask", { id }));
    expect(task.status.state).toBe("TASK_STATE_COMPLETED");
    expect(task.artifacts?.[0].parts[1].data).toMatchObject({ outcome: "won" });
    expect(frames).toHaveLength(sent);
  });

  it("sends each board's end line on its final move, whatever went out before it", async () => {
    const { send, frames } = setup({ seeds: [BOOM, WIN] });
    send("start board beginner");
    await playToEnd(frames);
    const first = frames.length;
    // The win follows the boom's line, and other lines, within every gap.
    send("start board beginner");
    await playToEnd(frames, first);

    for (const [from, to, line] of [
      [0, first, /^That board is over: .*hit a mine\./],
      [first, frames.length, WIN_LINE],
    ] as const) {
      // The final board frame, its state, then its end line, all in one tick.
      const board = frames.slice(from, to);
      const last = board.at(-1)!;
      expect(last.kind === "message" && last.message.type === "notify").toBe(
        true,
      );
      expect(spokenTexts([last])[0]).toMatch(line);
      const ended = board.findLastIndex((f) => f.kind === "board");
      expect(boards([board[ended]])[0].status).toMatch(/^(won|lost)$/);
      expect(board.slice(ended + 1).map((f) => f.kind)).toEqual([
        "message",
        "message",
      ]);
    }
  });

  it("allows a new board after the previous one ended", async () => {
    const { send, frames } = setup({ seeds: [WIN, BOOM] });
    send("start board beginner");
    await playToEnd(frames);
    expect(taskOf(send("start board beginner")).status.state).toBe(
      "TASK_STATE_WORKING",
    );
  });
});

describe("cancel", () => {
  it("cancels a running board, aborts its decision and sends the canceled frames", async () => {
    const signals: AbortSignal[] = [];
    const { send, call, frames } = setup({ seats: [() => stuckSeat(signals)] });
    const { id } = taskOf(send("start board beginner"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);
    const sent = frames.length;

    const task = taskOf(call("CancelTask", { id }));
    expect(task.status.state).toBe("TASK_STATE_CANCELED");
    expect(signals[0].aborted).toBe(true);
    expect(taskOf(call("GetTask", { id })).status.state).toBe(
      "TASK_STATE_CANCELED",
    );
    await vi.advanceTimersByTimeAsync(30_000);
    const after = frames.slice(sent);
    expect(after.filter((f) => f.kind === "board")).toEqual([
      { kind: "board", board: expect.objectContaining({ status: "canceled" }) },
    ]);
    expect(
      after.flatMap((f) => (f.kind === "message" ? [f.message] : [])),
    ).toEqual([{ type: "context", key: "state", text: CANCELED_STATE_TEXT }]);
  });

  it("allows a new board after a cancel", () => {
    const { send, call } = setup({ seats: [() => stuckSeat()] });
    const { id } = taskOf(send("start board beginner"));
    call("CancelTask", { id });
    expect(taskOf(send("start board beginner")).status.state).toBe(
      "TASK_STATE_WORKING",
    );
  });

  it("cancels the task when the match faults, logging only a fixed message", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { send, call, frames } = setup({
      seats: [
        (style) => ({
          player: createRulePlayer(style),
          // Read on the final move, so the match faults there.
          usage: () => {
            throw new Error("usage failed");
          },
        }),
      ],
    });
    const { id } = taskOf(send("start board beginner"));
    await playToEnd(frames);
    await vi.advanceTimersByTimeAsync(0);

    const task = taskOf(call("GetTask", { id }));
    expect(task.status.state).toBe("TASK_STATE_CANCELED");
    expect(statusText(task)).toBe("Board stopped on a game fault");
    expect(task.artifacts).toBeUndefined();
    expect(errors.mock.calls).toEqual([
      ["A board stopped on an unexpected fault"],
    ]);
    expect(taskOf(send("start board beginner")).status.state).toBe(
      "TASK_STATE_WORKING",
    );
  });

  it("ignores a run's end after its cancel, and a second end", () => {
    const contexts: GameRunContext[] = [];
    const fake: GameModule = {
      name: "Fake",
      noun: "Fake",
      hint: 'Say "start fake".',
      skill: { id: "fake", name: "Fake", description: "Fake.", tags: [] },
      command: (text) =>
        text === "start fake"
          ? {
              started: "Fake started",
              begin: (context) => {
                contexts.push(context);
                return { start: () => new Promise(() => {}), cancel() {} };
              },
            }
          : null,
    };
    let counter = 0;
    const brain = createGameBrain({
      now: () => Date.now(),
      newTaskId: () => `task-${++counter}`,
      newSeed: () => 1,
      games: [fake],
      send: () => {},
    });
    brains.push(brain);
    const call = (method: string, params: unknown) =>
      brain.handleRpc(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        "1.0",
      );
    const start = () =>
      call("SendMessage", {
        message: {
          messageId: "m",
          role: "ROLE_USER",
          parts: [{ text: "start fake" }],
        },
      });
    const get = (id: string) => taskOf(call("GetTask", { id }));
    const end = (context: GameRunContext, status: string) =>
      context.onEnd({
        status,
        artifact: { name: "fake-result", text: status, data: {} },
      });

    const canceled = taskOf(start());
    call("CancelTask", { id: canceled.id });
    end(contexts[0], "Late end");
    expect(get(canceled.id).status.state).toBe("TASK_STATE_CANCELED");
    expect(get(canceled.id).artifacts).toBeUndefined();

    const ended = taskOf(start());
    end(contexts[1], "First end");
    const newer = taskOf(start());
    end(contexts[1], "Second end");
    end(contexts[0], "Late end");
    expect(statusText(get(ended.id))).toBe("First end");
    expect(get(ended.id).artifacts?.[0].parts[0].text).toBe("First end");
    expect(get(newer.id).status.state).toBe("TASK_STATE_WORKING");
    expect(statusText(taskOf(start()))).toBe(
      "A fake is already running. Cancel it first.",
    );
  });

  it("only ever reports the four task states", async () => {
    const seen = new Set<A2ATaskState>();
    const { send, call, frames } = setup({
      seeds: [WIN, BOOM],
      seats: [
        (style) => ({
          player: createRulePlayer(style),
          usage: () => ({ llmCalls: 0, tokens: 0 }),
        }),
        () => stuckSeat(),
      ],
    });
    const record = (task: A2ATask) => {
      seen.add(task.status.state);
      return task;
    };
    record(taskOf(send("dance")));
    const won = record(taskOf(send("start board beginner")));
    await playToEnd(frames);
    record(taskOf(call("GetTask", { id: won.id })));
    const stuck = record(taskOf(send("start board beginner")));
    record(taskOf(call("CancelTask", { id: stuck.id })));
    expect(seen).toEqual(
      new Set([
        "TASK_STATE_REJECTED",
        "TASK_STATE_WORKING",
        "TASK_STATE_COMPLETED",
        "TASK_STATE_CANCELED",
      ]),
    );
  });
});

describe("a High-Low deck", () => {
  it("starts a working task whose view frames are all hilo, and builds the seat from the style part", async () => {
    const { startDeck, deckStyles, styles, frames } = setup({ seeds: [DECK] });
    const task = taskOf(startDeck({ ...DECK_STYLE, extra: "ignored" }));
    expect(task.status.state).toBe("TASK_STATE_WORKING");
    expect(statusText(task)).toBe("Deck started");
    expect(deckStyles).toEqual([DECK_STYLE]);
    expect(styles).toEqual([]);
    // The first card is published before SendMessage returns.
    expect(hilos(frames)[0]).toMatchObject({ run: 1, status: "playing" });

    await playDeckToEnd(frames);
    expect(boards(frames)).toEqual([]);
    // One reveal per call, whatever the deck's length.
    expect(hilos(frames).filter((h) => h.drawn !== undefined)).toHaveLength(
      HIGH_LOW_CALLS,
    );
  });

  it("starts a working task from a style with no talkEvery, seating the player with 3", () => {
    const { startDeck, deckStyles } = setup({ seeds: [DECK] });
    const { talkEvery: _omitted, ...written } = DECK_STYLE;
    const task = taskOf(startDeck(written));
    expect(task.status.state).toBe("TASK_STATE_WORKING");
    expect(deckStyles).toEqual([{ ...DECK_STYLE, talkEvery: 3 }]);
  });

  it("rejects a style whose talkEvery is 0 with its reason", () => {
    const { startDeck, deckStyles } = setup();
    const task = taskOf(startDeck({ ...DECK_STYLE, talkEvery: 0 }));
    expect(task.status.state).toBe("TASK_STATE_REJECTED");
    expect(statusText(task)).toContain("malformed High-Low style");
    expect(statusText(task)).toContain(
      "talkEvery must be an integer of at least 1",
    );
    expect(deckStyles).toEqual([]);
  });

  it("shows progress in the status message as the deck plays", async () => {
    const { startDeck, call } = setup({ seeds: [DECK] });
    const { id } = taskOf(startDeck());
    await vi.advanceTimersByTimeAsync(10_000);
    const task = taskOf(call("GetTask", { id }));
    expect(task.status.state).toBe("TASK_STATE_WORKING");
    expect(statusText(task)).toMatch(
      new RegExp(`^Playing: [1-9]\\d* of ${HIGH_LOW_CALLS} calls made`),
    );
  });

  it("rejects a missing, a second or a malformed style part with its reason", () => {
    const { sendParts, startDeck, deckStyles, frames } = setup();
    const missing = taskOf(sendParts([{ text: "start high-low" }]));
    const second = taskOf(
      sendParts([
        { text: "start high-low" },
        { data: DECK_STYLE },
        { data: DECK_STYLE },
      ]),
    );
    for (const task of [missing, second]) {
      expect(task.status.state).toBe("TASK_STATE_REJECTED");
      expect(statusText(task)).toContain('"start high-low" needs exactly one');
    }
    const malformed = taskOf(startDeck({ ...DECK_STYLE, closeMargin: 0.5 }));
    expect(malformed.status.state).toBe("TASK_STATE_REJECTED");
    expect(statusText(malformed)).toContain("malformed High-Low style");
    expect(statusText(malformed)).toContain("closeMargin");
    // A Minesweeper play style is not a High-Low style.
    const playStyle = taskOf(startDeck(STYLE));
    expect(playStyle.status.state).toBe("TASK_STATE_REJECTED");
    expect(statusText(playStyle)).toContain("malformed High-Low style");
    expect(deckStyles).toEqual([]);
    expect(frames).toEqual([]);
  });

  it("names both start commands when no game claims a command", () => {
    const { send } = setup();
    for (const text of ["start high-low now", "start deck", "dance"]) {
      const task = taskOf(send(text, DECK_STYLE));
      expect(task.status.state).toBe("TASK_STATE_REJECTED");
      expect(statusText(task)).toContain('"start board beginner"');
      expect(statusText(task)).toContain('"start high-low"');
    }
  });

  it("starts round 2 from `start high-low round 2`, opening with the round-2 line", async () => {
    const { send, frames, deckStyles } = setup({ seeds: [DECK] });
    const task = taskOf(send("start high-low round 2", DECK_STYLE));
    expect(task.status.state).toBe("TASK_STATE_WORKING");
    expect(deckStyles).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(spokenTexts(frames)[0]).toBe(
      "You still have time for one more round of High-Low, so you started round 2.",
    );
  });

  it("opens with today's line for `start high-low` and `start high-low round 1`", async () => {
    for (const text of ["start high-low", "start high-low round 1"]) {
      const { send, frames } = setup({ seeds: [DECK] });
      const task = taskOf(send(text, DECK_STYLE));
      expect(task.status.state).toBe("TASK_STATE_WORKING");
      await vi.advanceTimersByTimeAsync(0);
      expect(spokenTexts(frames)[0]).toMatch(/^You started a new deck on /);
    }
  });

  it("does not recognise a round outside 1 to 99 or not written as an integer", () => {
    const { send, deckStyles } = setup();
    for (const text of [
      "start high-low round 0",
      "start high-low round 100",
      "start high-low round two",
      "start high-low round 2 now",
    ]) {
      const task = taskOf(send(text, DECK_STYLE));
      expect(task.status.state).toBe("TASK_STATE_REJECTED");
      expect(statusText(task)).toContain('"start board beginner"');
      expect(statusText(task)).toContain('"start high-low"');
    }
    expect(deckStyles).toEqual([]);
  });

  it("completes on the last call with the result in the high-low-result artifact", async () => {
    const { startDeck, call, frames } = setup({ seeds: [DECK] });
    const start = Date.now();
    const { id } = taskOf(startDeck());
    await playDeckToEnd(frames);

    const last = hilos(frames).at(-1)!;
    expect(last.status).toBe("over");
    const task = taskOf(call("GetTask", { id }));
    expect(task.status.state).toBe("TASK_STATE_COMPLETED");
    expect(statusText(task)).toBe("Deck over");
    expect(task.artifacts).toHaveLength(1);
    const [artifact] = task.artifacts!;
    expect(artifact.artifactId).toBe(`${id}:result`);
    expect(artifact.name).toBe("high-low-result");
    const data = artifact.parts[1].data as Record<string, number>;
    expect(Object.keys(data).sort()).toEqual(
      [
        "banked",
        "busts",
        "cashOuts",
        "durationMs",
        "llmCalls",
        "playerTokens",
        "runs",
      ].sort(),
    );
    expect(data).toMatchObject({
      banked: last.banked,
      durationMs: Date.now() - start,
      llmCalls: 3,
      playerTokens: 456,
    });
    const settled = hilos(frames).filter((h) => h.outcome !== undefined);
    expect(data.busts).toBe(settled.filter((h) => h.outcome === "bust").length);
    expect(data.cashOuts).toBe(
      settled.filter((h) => h.outcome === "banked").length,
    );
    expect(data.runs).toBe(last.run);
    expect(artifact.parts[0].text).toBe(
      `Banked ${data.banked} points over ${data.runs} runs in ${Math.round(data.durationMs / 1000)} s, with ${data.cashOuts} ${data.cashOuts === 1 ? "cash-out" : "cash-outs"} and ${data.busts} ${data.busts === 1 ? "bust" : "busts"}`,
    );
    expect(spokenTexts(frames).some((t) => DECK_END_LINE.test(t))).toBe(true);
  });

  it("cancels a running deck with the Deck canceled text and only the canceled frames", async () => {
    const { startDeck, call, frames } = setup({ deckSeats: [stuckDeckSeat] });
    const { id } = taskOf(startDeck());
    await vi.advanceTimersByTimeAsync(5_000);
    const sent = frames.length;

    const task = taskOf(call("CancelTask", { id }));
    expect(task.status.state).toBe("TASK_STATE_CANCELED");
    expect(statusText(task)).toBe("Deck canceled");
    await vi.advanceTimersByTimeAsync(30_000);
    const after = frames.slice(sent);
    expect(after).toEqual([
      { kind: "hilo", hilo: expect.objectContaining({ status: "canceled" }) },
      {
        kind: "message",
        message: {
          type: "context",
          key: "state",
          text: CANCELED_DECK_STATE_TEXT,
        },
      },
    ]);
    expect(taskOf(call("GetTask", { id })).artifacts).toBeUndefined();
  });
});

describe("one task at a time", () => {
  it("rejects a board while a deck runs, naming the deck", () => {
    const { send, startDeck, styles } = setup({ deckSeats: [stuckDeckSeat] });
    startDeck();
    const task = taskOf(send("start board beginner"));
    expect(task.status.state).toBe("TASK_STATE_REJECTED");
    expect(statusText(task)).toBe(
      "A deck is already running. Cancel it first.",
    );
    expect(styles).toEqual([]);
  });

  it("rejects a deck while a board runs, naming the board", () => {
    const { send, startDeck, deckStyles, frames } = setup({
      seats: [() => stuckSeat()],
    });
    send("start board beginner");
    const task = taskOf(startDeck());
    expect(task.status.state).toBe("TASK_STATE_REJECTED");
    expect(statusText(task)).toBe(
      "A board is already running. Cancel it first.",
    );
    expect(deckStyles).toEqual([]);
    expect(hilos(frames)).toEqual([]);
  });

  it("still checks a deck's style part while a board runs", () => {
    const { send, startDeck } = setup({ seats: [() => stuckSeat()] });
    send("start board beginner");
    expect(statusText(taskOf(startDeck(STYLE)))).toContain(
      "malformed High-Low style",
    );
  });
});

describe("the show's line reports", () => {
  const ruleSeat = (style: PlayStyle): MatchSeat => ({
    player: createRulePlayer(style),
    usage: () => ({ llmCalls: 0, tokens: 0 }),
  });

  it("stops a board at its first wait while the listener is silent, and moves on with its report or its release", async () => {
    const { brain, send, frames } = setup({
      listener: () => SHOW,
      timing: { lineStartMs: 60_000 },
    });
    send("start board beginner");
    await stepUntil(() => gated(frames).length > 0);
    const [first] = gated(frames);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(gated(frames)).toEqual([first]);
    expect(boardsAfter(frames, first.id)).toEqual([]);

    // Only the listener the line was sent under can end its wait.
    brain.line(first.id, "over", OTHER);
    brain.release(OTHER);
    await vi.advanceTimersByTimeAsync(0);
    expect(boardsAfter(frames, first.id)).toEqual([]);

    brain.line(first.id, "over", SHOW);
    await stepUntil(() => gated(frames).length > 1);
    const second = gated(frames)[1];
    expect(boardsAfter(frames, first.id).length).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(boardsAfter(frames, second.id)).toEqual([]);

    brain.release(SHOW);
    await vi.advanceTimersByTimeAsync(0);
    expect(boardsAfter(frames, second.id).length).toBeGreaterThan(0);
  });

  it("leaves no timer pending when closed during a wait", async () => {
    const { brain, send, frames } = setup({
      listener: () => SHOW,
      timing: { lineStartMs: 60_000 },
    });
    send("start board beginner");
    await stepUntil(() => gated(frames).length > 0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    brain.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("opens each next board only once the last board's end line is over, or the start bound after the end", async () => {
    const { brain, send, frames } = setup({
      seeds: [BOOM, WIN, WIN],
      seats: [ruleSeat, ruleSeat, () => stuckSeat()],
      listener: () => SHOW,
    });
    const lineStartMs = 12_000;
    send("start board beginner");
    await playToEnd(frames);
    const boomEnd = gated(frames).at(-1)!;
    expect(boomEnd.text).toMatch(/^That board is over: .*hit a mine\./);
    expect(boomEnd.id).toMatch(/^task-1:/);
    // Sent on the final move: the final board frame, its state, its end line.
    expect(frames.slice(-3).map((f) => f.kind)).toEqual([
      "board",
      "message",
      "message",
    ]);
    expect(frames.at(-1)).toEqual({ kind: "message", message: boomEnd });

    // The show stays silent: the start bound after the end, whatever the
    // SendMessage in between.
    const second = frames.length;
    const boomAt = Date.now();
    send("start board beginner");
    expect(boards(frames.slice(second))).toEqual([]);
    await vi.advanceTimersByTimeAsync(lineStartMs - 1);
    expect(boards(frames.slice(second))).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(boards(frames.slice(second))).toEqual([
      expect.objectContaining({ status: "playing" }),
    ]);
    expect(Date.now() - boomAt).toBe(lineStartMs);

    await playToEnd(frames, second);
    const winEnd = gated(frames).at(-1)!;
    expect(winEnd.text).toMatch(WIN_LINE);
    expect(winEnd.id).toMatch(/^task-2:/);
    expect(frames.at(-1)).toEqual({ kind: "message", message: winEnd });

    // Reported over: the next board opens then, not before.
    const third = frames.length;
    send("start board beginner");
    await vi.advanceTimersByTimeAsync(lineStartMs - 1);
    expect(boards(frames.slice(third))).toEqual([]);
    brain.line(winEnd.id, "over", SHOW);
    expect(boards(frames.slice(third))).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(boards(frames.slice(third))).toEqual([
      expect.objectContaining({ status: "playing" }),
    ]);
    expect(spokenTexts(frames.slice(third)).some((t) => END_LINE.test(t))).toBe(
      false,
    );
  });

  it("opens a board after a deck only once the deck's end line is over", async () => {
    const { brain, send, startDeck, frames } = setup({
      seeds: [DECK, WIN],
      seats: [() => stuckSeat()],
      listener: () => SHOW,
    });
    startDeck();
    await playDeckToEnd(frames);
    const deckEnd = gated(frames).at(-1)!;
    expect(deckEnd.text).toMatch(DECK_END_LINE);
    expect(frames.at(-1)).toEqual({ kind: "message", message: deckEnd });

    const next = frames.length;
    send("start board beginner");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(frames.slice(next)).toEqual([]);
    brain.line(deckEnd.id, "over", SHOW);
    await vi.advanceTimersByTimeAsync(0);
    expect(boards(frames.slice(next))[0]).toMatchObject({ status: "playing" });
    expect(hilos(frames.slice(next))).toEqual([]);
  });

  it("opens a deck after a board only once the board's end line is over", async () => {
    const { brain, send, startDeck, frames } = setup({
      seeds: [BOOM, DECK],
      seats: [ruleSeat],
      deckSeats: [stuckDeckSeat],
      listener: () => SHOW,
    });
    send("start board beginner");
    await playToEnd(frames);
    const boardEnd = gated(frames).at(-1)!;
    expect(boardEnd.text).toMatch(END_LINE);
    expect(frames.at(-1)).toEqual({ kind: "message", message: boardEnd });

    const next = frames.length;
    startDeck();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(frames.slice(next)).toEqual([]);
    brain.line(boardEnd.id, "over", SHOW);
    await vi.advanceTimersByTimeAsync(0);
    expect(hilos(frames.slice(next))[0]).toMatchObject({
      run: 1,
      status: "playing",
    });
    expect(boards(frames.slice(next))).toEqual([]);
  });

  it("opens a new board inside its SendMessage after a cancel during the announcement's wait", async () => {
    const { send, call, frames } = setup({
      seeds: [WIN, WIN],
      listener: () => SHOW,
    });
    const { id } = taskOf(send("start board beginner"));
    await stepUntil(() => gated(frames).some((n) => ANNOUNCEMENT.test(n.text)));
    const announcement = gated(frames).at(-1)!;
    // Past the guess hold: only the announcement's wait holds the reveal.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(boardsAfter(frames, announcement.id)).toEqual([]);

    call("CancelTask", { id });
    const next = frames.length;
    expect(taskOf(send("start board beginner")).status.state).toBe(
      "TASK_STATE_WORKING",
    );
    expect(boards(frames.slice(next))[0]).toMatchObject({
      status: "playing",
    });
  });
});

describe("the show's floor", () => {
  it("passes each floor report to the outbox a run waits on, with its sender", async () => {
    const contexts: GameRunContext[] = [];
    const fake: GameModule = {
      name: "Fake",
      noun: "Fake",
      hint: 'Say "start fake".',
      skill: { id: "fake", name: "Fake", description: "Fake.", tags: [] },
      command: (text) =>
        text === "start fake"
          ? {
              started: "Fake started",
              begin: (context) => {
                contexts.push(context);
                return { start: () => new Promise(() => {}), cancel() {} };
              },
            }
          : null,
    };
    const brain = createGameBrain({
      now: () => Date.now(),
      newTaskId: () => "task-1",
      newSeed: () => 1,
      games: [fake],
      send: () => {},
      listener: () => SHOW,
    });
    brains.push(brain);
    brain.handleRpc(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "SendMessage",
        params: {
          message: {
            messageId: "m",
            role: "ROLE_USER",
            parts: [{ text: "start fake" }],
          },
        },
      }),
      "1.0",
    );
    const { outbox } = contexts[0];

    brain.floor(true, SHOW);
    let free = false;
    void outbox.free(new AbortController().signal).then(() => {
      free = true;
    });
    // Only the listener's report frees it.
    brain.floor(false, OTHER);
    await vi.advanceTimersByTimeAsync(0);
    expect(free).toBe(false);
    brain.floor(false, SHOW);
    await vi.advanceTimersByTimeAsync(0);
    expect(free).toBe(true);
  });
});

describe("lastView", () => {
  it("is null before any board and the last board frame after", async () => {
    const { brain, send, frames } = setup();
    expect(brain.lastView()).toBeNull();
    send("start board beginner");
    await vi.advanceTimersByTimeAsync(5_000);
    const last = brain.lastView();
    expect(last).not.toBeNull();
    expect(parseGameFrame(last!)).toEqual({
      success: true,
      view: boards(frames).at(-1),
    });
  });
});

describe("refusals", () => {
  it("answers GetTask and CancelTask on an unknown id with -32001", () => {
    const { call } = setup();
    expect(codeOf(call("GetTask", { id: "nope" }))).toBe(A2A_TASK_NOT_FOUND);
    expect(codeOf(call("CancelTask", { id: "nope" }))).toBe(A2A_TASK_NOT_FOUND);
  });

  it("answers CancelTask on a terminal task with -32002", () => {
    const { send, call } = setup({ seats: [() => stuckSeat()] });
    const { id } = taskOf(send("start board beginner"));
    call("CancelTask", { id });
    expect(codeOf(call("CancelTask", { id }))).toBe(A2A_TASK_NOT_CANCELABLE);
  });

  it("answers an unknown method with -32601", () => {
    expect(codeOf(setup().call("Nope", {}))).toBe(JSONRPC_METHOD_NOT_FOUND);
  });

  it("answers bad params with -32602", () => {
    const { call } = setup();
    expect(codeOf(call("GetTask", {}))).toBe(JSONRPC_INVALID_PARAMS);
    expect(codeOf(call("GetTask"))).toBe(JSONRPC_INVALID_PARAMS);
    expect(codeOf(call("CancelTask", { id: 3 }))).toBe(JSONRPC_INVALID_PARAMS);
    expect(codeOf(call("SendMessage", { message: "x" }))).toBe(
      JSONRPC_INVALID_PARAMS,
    );
    expect(
      codeOf(
        call("SendMessage", {
          message: {
            messageId: "m",
            role: "ROLE_AGENT",
            parts: [{ text: "start board beginner" }, { data: STYLE }],
          },
        }),
      ),
    ).toBe(JSONRPC_INVALID_PARAMS);
  });

  it("answers a version other than 1.0 with -32009", () => {
    const { call } = setup();
    expect(codeOf(call("GetTask", { id: "x" }, "0.3"))).toBe(
      A2A_VERSION_NOT_SUPPORTED,
    );
    expect(
      codeOf(
        setup().brain.handleRpc(
          JSON.stringify({ jsonrpc: "2.0", id: 1, method: "GetTask" }),
          undefined,
        ),
      ),
    ).toBe(A2A_VERSION_NOT_SUPPORTED);
  });

  it("answers invalid JSON with -32700 and a bad envelope with -32600", () => {
    const { brain } = setup();
    expect(codeOf(brain.handleRpc("{nope", "1.0"))).toBe(JSONRPC_PARSE_ERROR);
    expect(codeOf(brain.handleRpc("[]", "1.0"))).toBe(-32600);
  });

  it("echoes the request id", () => {
    const { brain } = setup();
    const response = brain.handleRpc(
      JSON.stringify({ jsonrpc: "2.0", id: "abc", method: "Nope" }),
      "1.0",
    );
    expect(response.id).toBe("abc");
  });
});

describe("retention", () => {
  it("keeps the working task reachable while old rejected ones are evicted", () => {
    const { send, call } = setup({ seats: [() => stuckSeat()] });
    const { id } = taskOf(send("start board beginner"));
    const rejected: string[] = [];
    for (let i = 0; i < 25; i += 1) rejected.push(taskOf(send("dance")).id);

    expect(taskOf(call("GetTask", { id })).status.state).toBe(
      "TASK_STATE_WORKING",
    );
    // 20 kept: the working task and the 19 newest rejected ones.
    expect(codeOf(call("GetTask", { id: rejected[0] }))).toBe(
      A2A_TASK_NOT_FOUND,
    );
    expect(codeOf(call("GetTask", { id: rejected[5] }))).toBe(
      A2A_TASK_NOT_FOUND,
    );
    expect(taskOf(call("GetTask", { id: rejected[6] })).id).toBe(rejected[6]);
    expect(taskOf(call("GetTask", { id: rejected.at(-1) })).id).toBe(
      rejected.at(-1),
    );
    expect(taskOf(call("CancelTask", { id })).status.state).toBe(
      "TASK_STATE_CANCELED",
    );
  });
});

describe("agentCard", () => {
  it("passes parseAgentCard and describes the control plane", () => {
    const card = setup().brain.agentCard("http://127.0.0.1:3003");
    const parsed = parseAgentCard(card);
    expect(parsed.success).toBe(true);
    expect(card.supportedInterfaces).toEqual([
      {
        url: "http://127.0.0.1:3003/a2a",
        protocolBinding: "JSONRPC",
        protocolVersion: "1.0",
      },
    ]);
    expect(card.capabilities.streaming).toBe(false);
    expect(card.defaultInputModes).toEqual(["text/plain"]);
    expect(card.defaultOutputModes).toEqual(["text/plain"]);
    expect(card.name).toBe("Minesweeper and High-Low");
    expect(card.description).toContain("Minesweeper or High-Low");
    expect(card.skills.map((skill) => skill.id)).toEqual([
      "play-board",
      "play-high-low",
    ]);
    expect(card.skills[0].description).toContain("start board beginner");
    expect(card.skills[1].description).toContain("start high-low");
  });
});

// The raw frames of a whole board, pinned so the game-module seam can move
// without changing a byte the show sees. These literals are never edited.
describe("pinned frame sequences", () => {
  const START_AT = Date.UTC(2026, 0, 1);

  async function record(
    seed: number,
    difficulty: "beginner" | "intermediate",
    style: PlayStyle,
    listener: (() => unknown) | undefined,
  ) {
    vi.setSystemTime(START_AT);
    const lines: string[] = [];
    let counter = 0;
    const brain = createGameBrain({
      listener,
      now: () => Date.now(),
      newTaskId: () => `task-${++counter}`,
      newSeed: () => seed,
      games: [
        createMinesweeperGame({
          createSeat: (s) => ({
            player: createRulePlayer(s),
            usage: () => ({ llmCalls: 2, tokens: 345 }),
          }),
        }),
        createHighLowGame({
          createSeat: (s) => ({
            player: createHighLowRulePlayer(s),
            usage: () => ({ llmCalls: 0, tokens: 0 }),
          }),
        }),
      ],
      send: (raw) => lines.push(`${Date.now() - START_AT} ${raw}`),
    });
    brains.push(brain);
    const call = (method: string, params?: unknown) =>
      brain.handleRpc(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        "1.0",
      );
    const task = taskOf(
      call("SendMessage", {
        message: {
          messageId: "m1",
          role: "ROLE_USER",
          parts: [{ text: `start board ${difficulty}` }, { data: style }],
        },
      }),
    );
    await stepUntil(
      () =>
        taskOf(call("GetTask", { id: task.id })).status.state !==
        "TASK_STATE_WORKING",
    );
    // Let the outbox flush whatever it still holds after the task ends.
    await vi.advanceTimersByTimeAsync(60_000);
    return {
      state: taskOf(call("GetTask", { id: task.id })).status.state,
      count: lines.length,
      hash: createHash("sha256").update(lines.join("\n")).digest("hex"),
    };
  }

  const cases = [
    {
      name: "a beginner win",
      seed: WIN,
      difficulty: "beginner" as const,
      style: STYLE,
      state: "TASK_STATE_COMPLETED",
      silent: {
        count: 39,
        hash: "7939398eb2bee6f9c72ba7513f190747318aa981233bf50970dc425141d29b99",
      },
      unanswered: {
        count: 43,
        hash: "38a23ec075aa64681325736164ce42f7e2424d76277c1cf16c69ee18a56041c3",
      },
    },
    {
      name: "a beginner boom",
      seed: BOOM,
      difficulty: "beginner" as const,
      style: STYLE,
      state: "TASK_STATE_COMPLETED",
      silent: {
        count: 20,
        hash: "4c655cfab5a0b25daa000237fa32aab5e69f9804d5f3cbcacced96908ddf98b5",
      },
      unanswered: {
        count: 23,
        hash: "2728b8e7ecfccb73972737109b2276666c290adb2f582ddc50931667396de4de",
      },
    },
    {
      name: "an intermediate board in Haru's style",
      seed: 88,
      difficulty: "intermediate" as const,
      style: HARU_PLAY_STYLE,
      state: "TASK_STATE_COMPLETED",
      silent: {
        count: 158,
        hash: "1ec3a21d930f118fc41a9f3bf25a7b49ca6b1efb1fb1bb1d7d99afe8f386f1a3",
      },
      unanswered: {
        count: 163,
        hash: "a9c5e7e45c53cee4e117951d0cb65468ee99256c420598bf1eb99e95394565cb",
      },
    },
  ];

  for (const c of cases) {
    it(`${c.name} sends the same frames with no listener`, async () => {
      const got = await record(c.seed, c.difficulty, c.style, undefined);
      expect(got.state).toBe(c.state);
      expect({ count: got.count, hash: got.hash }).toEqual(c.silent);
    });

    it(`${c.name} sends the same frames with a listener that never answers`, async () => {
      const got = await record(c.seed, c.difficulty, c.style, () => SHOW);
      expect(got.state).toBe(c.state);
      expect({ count: got.count, hash: got.hash }).toEqual(c.unanswered);
    });
  }
});
