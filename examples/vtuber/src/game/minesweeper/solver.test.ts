import { describe, expect, it } from "vitest";
import {
  DIFFICULTIES,
  createBoard,
  type BoardObservation,
  type CellView,
} from "./board.ts";
import { createRng } from "../rng.ts";
import { analyze, MAX_COMPONENT_CELLS, type Analysis } from "./solver.ts";

/**
 * Builds a view from a layout, one string per row: `o` open (its number is
 * computed from the layout), `h` hidden safe, `m` hidden mine, `f` flagged
 * mine, `F` flagged safe. The mine total counts `m` and `f`.
 */
function layout(rowsText: string[]): BoardObservation {
  const rows = rowsText.length;
  const cols = rowsText[0].length;
  const chars = rowsText.join("");
  const isMine = (c: number, r: number) =>
    c >= 0 &&
    c < cols &&
    r >= 0 &&
    r < rows &&
    "mf".includes(chars[r * cols + c]);
  const cells = [...chars].map((ch, i): CellView => {
    if (ch === "f" || ch === "F") return { state: "flagged" };
    if (ch !== "o") return { state: "hidden" };
    const col = i % cols;
    const row = Math.floor(i / cols);
    let number = 0;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (isMine(col + dc, row + dr)) number++;
      }
    }
    return { state: "open", number };
  });
  const mines = [...chars].filter((ch) => "mf".includes(ch)).length;
  return { cols, rows, mines, status: "playing", revision: 1, cells };
}

/**
 * One row where each `o` sees exactly the two hidden cells beside it, so the
 * hidden cells form one chain component: alternating mine, safe, mine, ...
 * Only the mine total tells the two alternations apart.
 */
function chain(hidden: number): BoardObservation {
  const text = Array.from({ length: hidden }, (_, j) =>
    j % 2 === 0 ? "m" : "h",
  ).join("o");
  return layout([text]);
}

/** Mine probability of every hidden cell over every placement the view allows. */
function bruteForce(view: BoardObservation): Map<number, number> {
  const { cols, rows, cells } = view;
  const unknown = cells.flatMap((c, i) =>
    c.state === "hidden" || c.state === "flagged" ? [i] : [],
  );
  const opens = cells.flatMap((c, i) =>
    c.state === "open" ? [{ i, number: c.number }] : [],
  );
  const hits = new Array<number>(cells.length).fill(0);
  let solutions = 0;
  const mine = new Array<boolean>(cells.length).fill(false);
  for (let mask = 0; mask < 1 << unknown.length; mask++) {
    let count = 0;
    unknown.forEach((cell, b) => {
      mine[cell] = (mask & (1 << b)) !== 0;
      if (mine[cell]) count++;
    });
    if (count !== view.mines) continue;
    const consistent = opens.every(({ i, number }) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      let n = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const c = col + dc;
          const r = row + dr;
          if (c >= 0 && c < cols && r >= 0 && r < rows && mine[r * cols + c])
            n++;
        }
      }
      return n === number;
    });
    if (!consistent) continue;
    solutions++;
    for (const cell of unknown) if (mine[cell]) hits[cell]++;
  }
  const out = new Map<number, number>();
  cells.forEach((c, i) => {
    if (c.state === "hidden") out.set(i, hits[i] / solutions);
  });
  return out;
}

function expectSane(analysis: Analysis) {
  for (const p of analysis.risk.values()) {
    expect(Number.isFinite(p)).toBe(true);
    expect(p).toBeGreaterThanOrEqual(0);
    expect(p).toBeLessThanOrEqual(1);
  }
}

describe("analyze: steps 1 and 2", () => {
  // maxSearchNodes 0 leaves only the rules: any enumeration would end inexact.
  const rulesOnly = { maxSearchNodes: 0 };

  it("applies the single-cell rules to a fixed point", () => {
    const analysis = analyze(layout(["hhm", "ooo"]), rulesOnly);
    expect(analysis).toMatchObject({ safe: [0, 1], mines: [2], exact: true });
    expect([...analysis.risk]).toEqual([
      [0, 0],
      [1, 0],
      [2, 1],
    ]);
  });

  it("solves a 1-2-1 that no single cell can", () => {
    // Clues 1, 2, 1 under A1..C1: {A,B} = 1 inside {A,B,C} = 2 proves C, and
    // {B,C} = 1 proves A; then B is safe.
    const analysis = analyze(layout(["mhm", "ooo"]), rulesOnly);
    expect(analysis).toMatchObject({ safe: [1], mines: [0, 2], exact: true });
  });

  it("treats a flag as a belief, not a proof", () => {
    // A misplaced flag on A1 must not prove C1 safe.
    const misplaced = analyze(layout(["Fom"]));
    expect(misplaced).toMatchObject({ safe: [], mines: [], exact: true });
    expect([...misplaced.risk]).toEqual([[2, 0.5]]);

    // A flagged cell the clues prove is a mine: in `mines`, never in `risk`.
    const proven = analyze(layout(["fhh", "ooo"]));
    expect(proven).toMatchObject({ safe: [1, 2], mines: [0], exact: true });
    expect([...proven.risk.keys()]).toEqual([1, 2]);
  });
});

describe("analyze: enumeration", () => {
  it("matches a brute-force count on seeded 4x4 and 5x5 boards", () => {
    let positions = 0;
    let uncertain = 0;
    const sizes = [
      { cols: 4, rows: 4, mines: 4 },
      { cols: 4, rows: 4, mines: 6 },
      { cols: 5, rows: 5, mines: 5 },
      { cols: 5, rows: 5, mines: 8 },
    ];
    for (const size of sizes) {
      for (let seed = 1; seed <= 15; seed++) {
        const board = createBoard({ ...size, seed });
        const rng = createRng(seed * 7919);
        board.apply({
          type: "reveal",
          col: Math.floor(rng() * size.cols),
          row: Math.floor(rng() * size.rows),
        });
        while (board.view().status === "playing") {
          const view = board.view();
          const analysis = analyze(view);
          const expected = bruteForce(view);
          expect(analysis.exact).toBe(true);
          expect([...analysis.risk.keys()]).toEqual([...expected.keys()]);
          for (const [cell, p] of expected) {
            expect(analysis.risk.get(cell)).toBeCloseTo(p, 9);
          }
          expect(analysis.safe).toEqual(
            [...expected].filter(([, p]) => p === 0).map(([i]) => i),
          );
          expect(analysis.mines).toEqual(
            [...expected].filter(([, p]) => p === 1).map(([i]) => i),
          );
          positions++;
          if (analysis.safe.length === 0) uncertain++;
          // Take a proven cell, else the lowest risk; a boom ends the board.
          const next =
            analysis.safe[0] ??
            [...analysis.risk].sort((a, b) => a[1] - b[1])[0][0];
          board.apply({
            type: "reveal",
            col: next % size.cols,
            row: Math.floor(next / size.cols),
          });
        }
      }
    }
    expect(positions).toBeGreaterThan(100);
    expect(uncertain).toBeGreaterThan(20);
  });

  it("lets the global mine count settle a frontier 50/50", () => {
    // A1 + C1 = 1 and C1 + E1 = 1: alone, C1 is a mine or A1 and E1 both are.
    const oneMine = analyze(layout(["homoh"]));
    expect(oneMine).toMatchObject({ safe: [0, 4], mines: [2], exact: true });

    const twoMines = analyze(layout(["mohom"]));
    expect(twoMines).toMatchObject({ safe: [2], mines: [0, 4], exact: true });
  });

  it("weights off-frontier cells by the ways to place the remaining mines", () => {
    // Frontier: C1 alone (1 way, 1 mine left for F1, G1: C(2,1) = 2) or A1
    // and E1 (1 way, 0 left: C(2,0) = 1). Weights 2 : 1, so C1 is 2/3 and
    // F1 is (2/3)(1/2) + (1/3)(0) = 1/3. Unweighted it would read 1/4.
    const analysis = analyze(layout(["homohmh"]));
    expect(analysis.exact).toBe(true);
    expect(analysis.risk.get(2)).toBeCloseTo(2 / 3, 12);
    expect(analysis.risk.get(0)).toBeCloseTo(1 / 3, 12);
    expect(analysis.risk.get(4)).toBeCloseTo(1 / 3, 12);
    expect(analysis.risk.get(5)).toBeCloseTo(1 / 3, 12);
    expect(analysis.risk.get(6)).toBeCloseTo(1 / 3, 12);
  });
});

describe("analyze: bounds", () => {
  it("does not enumerate a component over the size cap", () => {
    const view = chain(MAX_COMPONENT_CELLS + 2);
    const analysis = analyze(view);
    expect(analysis).toMatchObject({ safe: [], mines: [], exact: false });
    expect(analysis.risk.size).toBe(MAX_COMPONENT_CELLS + 2);
    expectSane(analysis);
  });

  it("keeps big boards finite", () => {
    const intermediate = createBoard({ ...DIFFICULTIES.intermediate, seed: 4 });
    intermediate.apply({ type: "reveal", col: 7, row: 7 });
    expectSane(analyze(intermediate.view()));

    // ~400 mines over ~1,500 unconstrained cells is C(1500, 400), far past the
    // largest double; log weights keep it finite.
    const huge = createBoard({ cols: 40, rows: 40, mines: 400, seed: 4 });
    huge.apply({ type: "reveal", col: 20, row: 20 });
    const analysis = analyze(huge.view());
    expect(analysis.exact).toBe(true);
    expectSane(analysis);
  });

  it("falls back to steps 1 and 2 when the search budget runs out", () => {
    const view = chain(MAX_COMPONENT_CELLS);
    const starved = analyze(view, { maxSearchNodes: 10 });
    expect(starved).toMatchObject({ safe: [], mines: [], exact: false });
    expect(starved.risk.size).toBe(MAX_COMPONENT_CELLS);
    expectSane(starved);

    const full = analyze(view);
    expect(full.exact).toBe(true);
    expect(full.mines).toHaveLength(Math.ceil(MAX_COMPONENT_CELLS / 2));
    expect(full.safe).toHaveLength(Math.floor(MAX_COMPONENT_CELLS / 2));
  });
});

describe("analyze: depth", () => {
  it("stops a novice at the single-cell rules", () => {
    const view = layout(["mhm", "ooo"]);
    expect(analyze(view, { depth: "novice" })).toMatchObject({
      safe: [],
      mines: [],
      exact: false,
    });
    expect(analyze(view, { depth: "casual" })).toMatchObject({
      safe: [1],
      mines: [0, 2],
      exact: false,
    });
    // The single-cell rules still run to a fixed point.
    expect(analyze(layout(["hhm", "ooo"]), { depth: "novice" })).toMatchObject({
      safe: [0, 1],
      mines: [2],
      exact: false,
    });
  });

  it("enumerates only for an expert, which is the default", () => {
    const view = layout(["homoh"]);
    const casual = analyze(view, { depth: "casual" });
    expect(casual).toMatchObject({ safe: [], mines: [], exact: false });
    expect([...casual.risk]).toEqual([
      [0, 0.5],
      [2, 0.5],
      [4, 0.5],
    ]);
    const expert = analyze(view, { depth: "expert" });
    expect(expert).toMatchObject({ safe: [0, 4], mines: [2], exact: true });
    expect(analyze(view)).toEqual(expert);
  });

  it("gives an estimate where an expert is exact", () => {
    // Two mines over the five undetermined cells; a clue's cells take its own.
    const view = layout(["homohmh"]);
    const casual = analyze(view, { depth: "casual" });
    expect(casual.exact).toBe(false);
    expect(casual.risk.get(2)).toBe(0.5);
    expect(casual.risk.get(5)).toBe(2 / 5);
  });

  it.each(["novice", "casual"] as const)(
    "lets a %s read a mine counter that is down to zero",
    (depth) => {
      // A1 proves the board's one mine on B1, so the cells behind it, which
      // touch no number, are safe rather than a guess at 0%.
      expect(analyze(layout(["omhh"]), { depth })).toEqual({
        safe: [2, 3],
        mines: [1],
        risk: new Map([
          [1, 1],
          [2, 0],
          [3, 0],
        ]),
        exact: false,
      });
    },
  );

  it("proves only true facts at every depth, fewer the lower it is", () => {
    const missed = { novice: 0, casual: 0 };
    for (const [difficulty, seeds] of [
      ["beginner", 30],
      ["intermediate", 30],
    ] as const) {
      const size = DIFFICULTIES[difficulty];
      for (let seed = 1; seed <= seeds; seed++) {
        const board = createBoard({ ...size, seed });
        board.apply({ type: "reveal", col: 4, row: 4 });
        while (board.view().status === "playing") {
          const view = board.view();
          const expert = analyze(view);
          const lower = {
            novice: analyze(view, { depth: "novice" }),
            casual: analyze(view, { depth: "casual" }),
          };
          const contains = (big: number[], small: number[]) =>
            small.every((i) => big.includes(i));
          for (const depth of ["novice", "casual"] as const) {
            const analysis = lower[depth];
            expect(analysis.exact).toBe(false);
            expectSane(analysis);
            expect([...analysis.risk.keys()]).toEqual([...expert.risk.keys()]);
            // A risk of 0 or 1 is a claim of proof, so a guess never has one.
            for (const [i, p] of analysis.risk) {
              expect(p === 0).toBe(analysis.safe.includes(i));
              if (analysis.safe.length > 0) continue;
              expect(p === 1).toBe(analysis.mines.includes(i));
            }
            if (expert.exact) {
              expect(contains(expert.safe, analysis.safe)).toBe(true);
              expect(contains(expert.mines, analysis.mines)).toBe(true);
            }
            if (expert.safe.length > 0 && analysis.safe.length === 0) {
              missed[depth]++;
            }
          }
          expect(contains(lower.casual.safe, lower.novice.safe)).toBe(true);
          expect(contains(lower.casual.mines, lower.novice.mines)).toBe(true);
          const next =
            expert.safe[0] ??
            [...expert.risk].sort((a, b) => a[1] - b[1])[0][0];
          board.apply({
            type: "reveal",
            col: next % size.cols,
            row: Math.floor(next / size.cols),
          });
        }
      }
    }
    expect(missed.casual).toBeGreaterThan(0);
    expect(missed.novice).toBeGreaterThan(missed.casual);
    // Analyzes every turn of 60 boards three times, which takes seconds.
  }, 30_000);
});
