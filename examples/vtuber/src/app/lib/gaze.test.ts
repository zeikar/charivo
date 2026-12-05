import { describe, expect, it } from "vitest";
import type { DirectorLogEntry, Line } from "../../director";
import type { GameBoardFrame, GameHiLoFrame } from "../../game/protocol";
import {
  createGazeTracker,
  gazeBoard,
  gazeTarget,
  gazeToward,
  sameTarget,
  type GazeInput,
  type GazeScene,
} from "./gaze";

const PLAYING = { playing: true };

const look = (scene: Partial<GazeScene>) => {
  const target = gazeTarget({
    phase: "silent",
    source: null,
    elapsedMs: 0,
    board: null,
    sinceSuperChatMs: Infinity,
    sinceBoomMs: Infinity,
    ...scene,
  });
  return target.kind === "cell" ? target.label : target.kind;
};

describe("gazeTarget", () => {
  it.each<[string, Partial<GazeScene>, string]>([
    [
      "reads the chat it answers",
      { phase: "thinking", source: "chat" },
      "chat",
    ],
    [
      "reads the chat over a board in play",
      { phase: "thinking", source: "chat", board: PLAYING },
      "chat",
    ],
    [
      "answers a chat to the viewers",
      { phase: "speaking", source: "chat" },
      "camera",
    ],
    [
      "glances back at the chat it answers",
      { phase: "speaking", source: "chat", elapsedMs: 4_500 },
      "chat",
    ],
    [
      "opens a segment to the viewers",
      { phase: "thinking", source: "segment" },
      "camera",
    ],
    [
      "opens a segment to the viewers over a board",
      { phase: "speaking", source: "segment", board: PLAYING },
      "camera",
    ],
    [
      "thinks about its play at the board",
      { phase: "thinking", source: "agent", board: PLAYING },
      "board",
    ],
    [
      "talks about its play at the board",
      { phase: "speaking", source: "agent", board: PLAYING },
      "board",
    ],
    [
      "and then to the viewers",
      { phase: "speaking", source: "agent", board: PLAYING, elapsedMs: 3_000 },
      "camera",
    ],
    [
      "talks unprompted at the board in play",
      { phase: "speaking", source: "idle", board: PLAYING },
      "board",
    ],
    [
      "talks unprompted to the viewers once the board is over",
      { phase: "speaking", source: "idle", board: { playing: false } },
      "camera",
    ],
    [
      "has no board to look at",
      { phase: "speaking", source: "agent" },
      "camera",
    ],
    ["watches the board in play", { board: PLAYING }, "board"],
    [
      "watches the cell it picks",
      { board: { playing: true, pending: "H9" } },
      "H9",
    ],
    ...(["thinking", "speaking"] as const).flatMap((phase) =>
      (["chat", "agent", "idle", "segment"] as const).map(
        (source): [string, Partial<GazeScene>, string] => [
          `watches the cell it picks while ${phase} about a ${source} line`,
          {
            phase,
            source,
            elapsedMs: 3_000,
            board: { playing: true, pending: "H9" },
            sinceSuperChatMs: 0,
          },
          "H9",
        ],
      ),
    ),
    ["rests on the viewers", {}, "camera"],
    ["glances at the chat at rest", { elapsedMs: 2_000 }, "chat"],
    ["leaves a finished board", { board: { playing: false } }, "camera"],
    [
      "glances at a super chat while it talks",
      { phase: "speaking", source: "idle", sinceSuperChatMs: 1_000 },
      "chat",
    ],
    ["looks away from it again", { sinceSuperChatMs: 1_200 }, "camera"],
    [
      "stares at a boom first",
      {
        phase: "speaking",
        source: "chat",
        board: { playing: false, boomCell: "H9" },
        sinceBoomMs: 1_000,
        sinceSuperChatMs: 0,
      },
      "H9",
    ],
    [
      "stares at the board when no pick led to the boom",
      { board: { playing: false }, sinceBoomMs: 0 },
      "board",
    ],
    [
      "and then goes on",
      { board: { playing: false }, sinceBoomMs: 1_500 },
      "camera",
    ],
  ])("%s", (_, scene, expected) => {
    expect(look(scene)).toBe(expected);
  });
});

describe("sameTarget", () => {
  it("tells cells apart by their label", () => {
    const h9 = { kind: "cell", label: "H9" } as const;
    expect(sameTarget(h9, { ...h9 })).toBe(true);
    expect(sameTarget(h9, { kind: "cell", label: "H8" })).toBe(false);
    expect(sameTarget(h9, { kind: "board" })).toBe(false);
  });
});

/** Steps a tracker through a show; every step is one second later. */
function follow(...inputs: Partial<GazeInput>[]) {
  const tracker = createGazeTracker();
  return inputs.map((input, i) => {
    const target = tracker.step(10_000 + i * 1_000, {
      line: null,
      speaking: false,
      board: null,
      entries: [],
      ...input,
    });
    return target.kind === "cell" ? target.label : target.kind;
  });
}

const line = (id: string, source: Line["source"]) => ({ id, source }) as Line;
const frame = (over: Partial<GameBoardFrame> = {}) =>
  gazeBoard({ type: "board", status: "playing", ...over } as GameBoardFrame);

const TURN: GameHiLoFrame = {
  type: "hilo",
  rev: 4,
  status: "playing",
  run: 1,
  left: 48,
  calls: 48,
  card: "9C",
  higher: 20,
  lower: 25,
  ifHigher: 225,
  ifLower: 180,
  rungs: [150],
  banked: 0,
  trail: ["5H", "2D"],
};
const PENDING: GameHiLoFrame = { ...TURN, pending: "higher" };
const BUST: GameHiLoFrame = {
  ...PENDING,
  rev: 5,
  drawn: "4H",
  outcome: "bust",
};
const hilo = (over: Partial<GameHiLoFrame> = {}) =>
  gazeBoard({ ...TURN, ...over });

describe("gazeBoard", () => {
  it("has nothing to look at without a view", () => {
    expect(gazeBoard(null)).toBeNull();
  });

  it("reads a board as playing, its pending cell and a loss", () => {
    expect(frame({ pending: "D4" })).toEqual({
      playing: true,
      pending: "D4",
      lost: false,
    });
    expect(frame({ status: "won" })).toEqual({
      playing: false,
      pending: undefined,
      lost: false,
    });
    expect(frame({ status: "lost" })).toMatchObject({
      playing: false,
      lost: true,
    });
  });

  it("reads a deck as playing, the next card while a call waits, and a bust as lost", () => {
    expect(gazeBoard(TURN)).toEqual({
      playing: true,
      pending: undefined,
      lost: false,
    });
    expect(gazeBoard(PENDING)).toMatchObject({
      playing: true,
      pending: "next",
      lost: false,
    });
    // Turned: the call is settled, so it is no longer waiting.
    expect(gazeBoard(BUST)).toEqual({
      playing: true,
      pending: undefined,
      lost: true,
    });
    expect(hilo({ pending: "lower", drawn: "QS", outcome: "correct" })).toEqual(
      { playing: true, pending: undefined, lost: false },
    );
    expect(hilo({ outcome: "banked" })?.lost).toBe(false);
    expect(hilo({ status: "canceled" })?.playing).toBe(false);
    expect(
      hilo({ status: "over", pending: "higher", drawn: "2S", outcome: "bust" }),
    ).toEqual({ playing: false, pending: undefined, lost: true });
  });
});

describe("createGazeTracker", () => {
  it("reads a chat until it answers, and is done once the audio ends", () => {
    const chat = line("1", "chat");
    expect(
      follow(
        { line: chat },
        { line: chat },
        { line: chat, speaking: true },
        // The line is still in flight, but its audio is over.
        { line: chat, board: frame() },
        { line: null, board: frame() },
      ),
    ).toEqual(["chat", "chat", "camera", "board", "board"]);
  });

  it("reads the next chat after one that was cut before it was spoken", () => {
    expect(
      follow({ line: line("1", "chat") }, {}, { line: line("2", "chat") }),
    ).toEqual(["chat", "camera", "chat"]);
  });

  it("times the glances of a line from when it is spoken", () => {
    const tracker = createGazeTracker();
    const at = (now: number, speaking: boolean) =>
      tracker.step(now, {
        line: line("1", "chat"),
        speaking,
        board: null,
        entries: [],
      }).kind;
    expect(at(0, false)).toBe("chat");
    expect(at(3_300, true)).toBe("camera");
    expect(at(7_300, true)).toBe("camera");
    expect(at(7_700, true)).toBe("chat");
  });

  it("forgets a pick once the next board starts", () => {
    expect(
      follow(
        { board: frame({ pending: "H9" }) },
        { board: frame({ status: "won" }) },
        { board: frame() },
        { board: frame({ status: "lost" }) },
      ),
    ).toEqual(["H9", "camera", "board", "board"]);
  });

  it("stares at the cell that blew up, then leaves the board", () => {
    expect(
      follow(
        { board: frame({ pending: "H9" }) },
        { board: frame({ status: "lost" }) },
        { board: frame({ status: "lost" }) },
        { board: frame({ status: "lost" }) },
      ),
    ).toEqual(["H9", "H9", "H9", "camera"]);
  });

  it("does not stare at a board it first sees lost", () => {
    expect(follow({ board: frame({ status: "lost" }) })).toEqual(["camera"]);
  });

  it("glances at a super chat as it arrives", () => {
    const entries = [
      {
        kind: "decision",
        at: 11_000,
        event: { kind: "chat", viewer: "Yui", text: "hi", highlighted: true },
      } as unknown as DirectorLogEntry,
    ];
    const talk = { line: line("1", "segment"), speaking: true };
    expect(
      follow(
        talk,
        { ...talk, entries },
        { ...talk, entries },
        { ...talk, entries },
      ),
    ).toEqual(["camera", "chat", "chat", "camera"]);
  });

  it("follows a deck: the table, the next card once called, a stare at a bust", () => {
    expect(
      follow(
        { board: gazeBoard(TURN) },
        { board: gazeBoard(PENDING) },
        { board: gazeBoard(PENDING) },
        { board: gazeBoard(BUST) },
        { board: gazeBoard(BUST) },
        // The next run's first card, a moment after the stare.
        { board: hilo({ rev: 6, run: 2, card: "4H", rungs: [], trail: [] }) },
      ),
    ).toEqual(["board", "next", "next", "next", "next", "board"]);
  });

  it("stares at a bust on the deck's last card", () => {
    expect(
      follow(
        { board: hilo({ left: 1, pending: "lower" }) },
        {
          board: hilo({
            status: "over",
            left: 1,
            pending: "lower",
            drawn: "KD",
            outcome: "bust",
          }),
        },
        {
          board: hilo({
            status: "over",
            left: 1,
            pending: "lower",
            drawn: "KD",
            outcome: "bust",
          }),
        },
      ),
    ).toEqual(["next", "next", "next"]);
  });

  it("keeps each look for a moment", () => {
    const tracker = createGazeTracker();
    const at = (now: number, pending?: string) =>
      tracker.step(now, {
        line: null,
        speaking: false,
        board: frame({ pending }),
        entries: [],
      });
    expect(at(0).kind).toBe("board");
    expect(at(600, "H9").kind).toBe("board");
    expect(at(700, "H9")).toEqual({ kind: "cell", label: "H9" });
    expect(at(1_300).kind).toBe("cell");
    expect(at(1_400).kind).toBe("board");
  });
});

describe("gazeToward", () => {
  const eyes = { x: 500, y: 500 };

  it.each([
    ["the eyes themselves", { x: 500, y: 500 }, { x: 0, y: 0 }],
    ["up and to the right", { x: 700, y: 300 }, { x: 0.425, y: 0.425 }],
    ["the far left, at most", { x: -5_000, y: 500 }, { x: -0.85, y: 0 }],
    ["the far bottom, at most", { x: 500, y: 5_000 }, { x: 0, y: -0.85 }],
  ])("turns toward %s", (_, target, gaze) => {
    const { x, y } = gazeToward(eyes, target, 400);
    expect(x).toBeCloseTo(gaze.x);
    expect(y).toBeCloseTo(gaze.y);
  });
});
