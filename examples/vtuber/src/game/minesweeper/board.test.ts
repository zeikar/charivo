import { describe, expect, it } from "vitest";
import {
  DIFFICULTIES,
  cellLabel,
  createBoard,
  createRng,
  parseCellLabel,
  type Board,
  type BoardEvent,
} from "./board.ts";

const BEGINNER = DIFFICULTIES.beginner;

function reveal(board: Board, col: number, row: number) {
  return board.apply({ type: "reveal", col, row });
}

function eventsOf(board: Board, col: number, row: number): BoardEvent[] {
  const result = reveal(board, col, row);
  if (!result.ok) throw new Error(`rejected: ${result.reason}`);
  return result.events;
}

/** Plays a board with the same seed to a loss, to learn where its mines are. */
function mineIndexes(
  config: { cols: number; rows: number; mines: number; seed: number },
  first: { col: number; row: number },
): number[] {
  const board = createBoard(config);
  reveal(board, first.col, first.row);
  for (let i = 0; i < config.cols * config.rows; i++) {
    if (board.view().status === "lost") break;
    reveal(board, i % config.cols, Math.floor(i / config.cols));
  }
  const view = board.view();
  expect(view.status).toBe("lost");
  return view.cells.flatMap((c, i) => (c.state === "mine" ? [i] : []));
}

describe("createRng", () => {
  it("repeats for one seed and stays in [0, 1)", () => {
    const a = createRng(7);
    const b = createRng(7);
    const seq = Array.from({ length: 50 }, () => a());
    expect(seq).toEqual(Array.from({ length: 50 }, () => b()));
    expect(seq.every((n) => n >= 0 && n < 1)).toBe(true);
    expect(createRng(8)()).not.toBe(createRng(7)());
  });
});

describe("cell labels", () => {
  it("round-trip at the corners", () => {
    expect(cellLabel(0, 0)).toBe("A1");
    expect(cellLabel(15, 15)).toBe("P16");
    expect(cellLabel(3, 3)).toBe("D4");
    expect(parseCellLabel("A1")).toEqual({ col: 0, row: 0 });
    expect(parseCellLabel("P16")).toEqual({ col: 15, row: 15 });
    expect(parseCellLabel("d4")).toEqual({ col: 3, row: 3 });
    for (const [c, r] of [
      [0, 0],
      [15, 0],
      [0, 15],
      [15, 15],
    ]) {
      expect(parseCellLabel(cellLabel(c, r))).toEqual({ col: c, row: r });
    }
  });

  it("rejects malformed labels", () => {
    for (const bad of ["", "4D", "A0", "A", "AA1", "A-1", "A1x"]) {
      expect(parseCellLabel(bad)).toBeNull();
    }
  });
});

describe("createBoard", () => {
  it("rejects a mine count that cannot fit outside the first-click area", () => {
    expect(() => createBoard({ cols: 3, rows: 3, mines: 1, seed: 1 })).toThrow(
      RangeError,
    );
    expect(() => createBoard({ cols: 4, rows: 4, mines: 8, seed: 1 })).toThrow(
      RangeError,
    );
    expect(() =>
      createBoard({ cols: 4, rows: 4, mines: 7, seed: 1 }),
    ).not.toThrow();
  });

  it("starts untouched and reveals no mine positions", () => {
    const view = createBoard({ ...BEGINNER, seed: 1 }).view();
    expect(view).toMatchObject({
      cols: 9,
      rows: 9,
      mines: 10,
      status: "ready",
      revision: 0,
    });
    expect(view.cells).toHaveLength(81);
    expect(view.cells.every((c) => c.state === "hidden")).toBe(true);
  });

  it("puts the same mines down for the same seed and first click", () => {
    const config = { ...BEGINNER, seed: 42 };
    const first = { col: 4, row: 4 };
    expect(mineIndexes(config, first)).toEqual(mineIndexes(config, first));
    expect(mineIndexes(config, first)).not.toEqual(
      mineIndexes({ ...config, seed: 43 }, first),
    );
  });

  it("places exactly the requested mines, none in the first click's 3x3", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const config = { ...DIFFICULTIES.intermediate, seed };
      const mines = mineIndexes(config, { col: 0, row: 0 });
      expect(mines).toHaveLength(40);
      for (const m of mines) {
        const col = m % 16;
        const row = Math.floor(m / 16);
        expect(col <= 1 && row <= 1).toBe(false);
      }
      const centre = mineIndexes(config, { col: 8, row: 8 });
      expect(centre).toHaveLength(40);
      for (const m of centre) {
        const col = m % 16;
        const row = Math.floor(m / 16);
        expect(Math.abs(col - 8) <= 1 && Math.abs(row - 8) <= 1).toBe(false);
      }
    }
  });

  it("opens a cascade from the first click", () => {
    const board = createBoard({ ...BEGINNER, seed: 11 });
    const [event] = eventsOf(board, 4, 4);
    expect(event).toMatchObject({ type: "opened", col: 4, row: 4, number: 0 });
    expect(event.type === "opened" && event.cascade).toBeGreaterThanOrEqual(9);
    const open = board.view().cells.filter((c) => c.state === "open");
    expect(open).toHaveLength(event.type === "opened" ? event.cascade : -1);
  });
});

describe("apply", () => {
  const config = { ...BEGINNER, seed: 5 };
  const first = { col: 4, row: 4 };
  const mines = mineIndexes(config, first);

  const started = () => {
    const board = createBoard(config);
    reveal(board, first.col, first.row);
    return board;
  };
  const hiddenSafe = (board: Board) =>
    board
      .view()
      .cells.findIndex((c, i) => c.state === "hidden" && !mines.includes(i));

  it("flags and unflags, bumping the revision each time", () => {
    const board = createBoard(config);
    expect(board.apply({ type: "flag", col: 0, row: 0 })).toEqual({
      ok: true,
      events: [{ type: "flagged", col: 0, row: 0, flagged: true }],
    });
    expect(board.view().cells[0]).toEqual({ state: "flagged" });
    expect(board.view().revision).toBe(1);
    expect(board.view().status).toBe("ready");
    expect(board.apply({ type: "flag", col: 0, row: 0 })).toEqual({
      ok: true,
      events: [{ type: "flagged", col: 0, row: 0, flagged: false }],
    });
    expect(board.view().cells[0]).toEqual({ state: "hidden" });
    expect(board.view().revision).toBe(2);
  });

  it("bumps the revision on a reveal and not on a rejection", () => {
    const board = createBoard(config);
    reveal(board, first.col, first.row);
    expect(board.view().revision).toBe(1);
    reveal(board, first.col, first.row);
    expect(board.view().revision).toBe(1);
  });

  it("opens a numbered cell on its own", () => {
    const board = started();
    const index = board
      .view()
      .cells.findIndex(
        (c, i) =>
          c.state === "hidden" &&
          !mines.includes(i) &&
          [-10, -9, -8, -1, 1, 8, 9, 10].some((d) => mines.includes(i + d)),
      );
    const col = index % 9;
    const row = Math.floor(index / 9);
    const [event] = eventsOf(board, col, row);
    if (event.type !== "opened") throw new Error("expected opened");
    expect(event.cascade).toBe(1);
    expect(event.number).toBeGreaterThan(0);
  });

  it("booms on a mine and reveals the mines once it is over", () => {
    const board = started();
    const m = mines[0];
    const events = eventsOf(board, m % 9, Math.floor(m / 9));
    expect(events).toEqual([
      { type: "boom", col: m % 9, row: Math.floor(m / 9) },
    ]);
    const view = board.view();
    expect(view.status).toBe("lost");
    expect(view.cells.filter((c) => c.state === "mine")).toHaveLength(10);
  });

  it("wins when every safe cell is open", () => {
    const board = started();
    let last: BoardEvent[] = [];
    for (let i = 0; i < 81; i++) {
      if (mines.includes(i) || board.view().cells[i].state === "open") continue;
      last = eventsOf(board, i % 9, Math.floor(i / 9));
    }
    expect(last.at(-1)).toEqual({ type: "won" });
    const view = board.view();
    expect(view.status).toBe("won");
    expect(view.cells.filter((c) => c.state === "open")).toHaveLength(71);
    expect(view.cells.some((c) => c.state === "mine")).toBe(false);
  });

  it("skips flagged cells when a cascade spreads", () => {
    const board = createBoard(config);
    board.apply({ type: "flag", col: 3, row: 3 });
    reveal(board, first.col, first.row);
    expect(board.view().cells[3 * 9 + 3]).toEqual({ state: "flagged" });
  });

  it("rejects an out-of-range cell", () => {
    const board = createBoard(config);
    for (const [col, row] of [
      [-1, 0],
      [0, -1],
      [9, 0],
      [0, 9],
      [1.5, 0],
    ]) {
      expect(reveal(board, col, row)).toEqual({
        ok: false,
        reason: "out-of-range",
      });
      expect(board.apply({ type: "flag", col, row })).toEqual({
        ok: false,
        reason: "out-of-range",
      });
    }
    expect(board.view().revision).toBe(0);
  });

  it("rejects revealing or flagging an opened cell", () => {
    const board = started();
    expect(reveal(board, first.col, first.row)).toEqual({
      ok: false,
      reason: "already-open",
    });
    expect(board.apply({ type: "flag", ...first })).toEqual({
      ok: false,
      reason: "not-flaggable",
    });
  });

  it("rejects revealing a flagged cell", () => {
    const board = started();
    const i = hiddenSafe(board);
    const col = i % 9;
    const row = Math.floor(i / 9);
    board.apply({ type: "flag", col, row });
    expect(reveal(board, col, row)).toEqual({ ok: false, reason: "flagged" });
  });

  it("rejects every action after the board ended", () => {
    const board = started();
    const m = mines[0];
    reveal(board, m % 9, Math.floor(m / 9));
    const revision = board.view().revision;
    expect(reveal(board, 0, 0)).toEqual({ ok: false, reason: "ended" });
    expect(board.apply({ type: "flag", col: 0, row: 0 })).toEqual({
      ok: false,
      reason: "ended",
    });
    expect(board.view().revision).toBe(revision);
  });
});
