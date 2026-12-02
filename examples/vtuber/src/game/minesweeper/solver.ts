// Minesweeper analysis over the public view: proven cells and mine odds.
// A flag is a belief, not a proof, so flagged cells stay unknowns here.

import type { PlaySkill } from "../play-style.ts";
import type { BoardObservation } from "./board.ts";

/** Components larger than this are not enumerated; the analysis turns heuristic. */
export const MAX_COMPONENT_CELLS = 35;
/** Backtracking nodes allowed per `analyze` call, across every component. */
export const MAX_SEARCH_NODES = 200_000;

export interface Analysis {
  /** Hidden, unflagged cells proven safe, as ascending row-major indexes. */
  safe: number[];
  /** Cells proven to hold a mine, flagged or not, as ascending row-major indexes. */
  mines: number[];
  /** Mine probability (0 to 1) of every hidden, unflagged cell, by row-major index. */
  risk: Map<number, number>;
  /** False when the depth or a bound ruled out enumeration: `risk` is then a heuristic. */
  exact: boolean;
}

export interface AnalyzeOptions {
  /**
   * How far to reason: `novice` stops at the single-cell rules, `casual` at
   * the subset rule, and `expert` (the default) enumerates too. What is proven
   * is true at every depth; a lower one only proves less.
   */
  depth?: PlaySkill;
  maxSearchNodes?: number;
}

interface Constraint {
  /** Ascending cell indexes. */
  cells: number[];
  mines: number;
}

interface Component {
  cells: number[];
  /** `counts[k]`: solutions with k mines. */
  counts: number[];
  /** `cellCounts[k][i]`: those solutions where `cells[i]` is a mine. */
  cellCounts: number[][];
}

const UNKNOWN = 0;
const SAFE = 1;
const MINE = 2;

export function analyze(
  view: BoardObservation,
  options: AnalyzeOptions = {},
): Analysis {
  const { cols, rows, cells } = view;
  const depth = options.depth ?? "expert";
  const maxSearchNodes = options.maxSearchNodes ?? MAX_SEARCH_NODES;
  const total = cols * rows;

  const neighbours = (index: number): number[] => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const out: number[] = [];
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const c = col + dc;
        const r = row + dr;
        if (
          (dr !== 0 || dc !== 0) &&
          c >= 0 &&
          c < cols &&
          r >= 0 &&
          r < rows
        ) {
          out.push(r * cols + c);
        }
      }
    }
    return out;
  };

  const isUnknown = (i: number) =>
    cells[i].state === "hidden" || cells[i].state === "flagged";

  const fate = new Array<number>(total).fill(UNKNOWN);
  let minesLeft = view.mines;
  const initial: Constraint[] = [];
  for (let i = 0; i < total; i++) {
    const cell = cells[i];
    if (cell.state === "mine") minesLeft--;
    if (cell.state !== "open") continue;
    const around = neighbours(i);
    const unknown = around.filter(isUnknown);
    if (unknown.length === 0) continue;
    const shown = around.filter((n) => cells[n].state === "mine").length;
    initial.push({ cells: unknown, mines: cell.number - shown });
  }

  const reduce = (): Constraint[] => {
    const seen = new Set<string>();
    const out: Constraint[] = [];
    for (const c of initial) {
      const open = c.cells.filter((i) => fate[i] === UNKNOWN);
      if (open.length === 0) continue;
      const key = open.join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      const proven = c.cells.filter((i) => fate[i] === MINE).length;
      out.push({ cells: open, mines: c.mines - proven });
    }
    return out;
  };

  const settle = (indexes: number[], value: number): boolean => {
    let changed = false;
    for (const i of indexes) {
      if (fate[i] === UNKNOWN) {
        fate[i] = value;
        changed = true;
      }
    }
    return changed;
  };

  // Steps 1 (single cells) and 2 (subsets) to a fixed point.
  let constraints = reduce();
  for (;;) {
    let changed = false;
    for (const c of constraints) {
      if (c.mines === 0) changed = settle(c.cells, SAFE) || changed;
      else if (c.mines === c.cells.length) {
        changed = settle(c.cells, MINE) || changed;
      }
    }
    if (!changed && depth !== "novice") {
      const sets = constraints.map((c) => new Set(c.cells));
      for (let a = 0; a < constraints.length; a++) {
        for (let b = 0; b < constraints.length; b++) {
          const small = constraints[a];
          const big = constraints[b];
          if (small.cells.length >= big.cells.length) continue;
          if (!small.cells.every((i) => sets[b].has(i))) continue;
          const rest = big.cells.filter((i) => !sets[a].has(i));
          const restMines = big.mines - small.mines;
          if (restMines === 0) changed = settle(rest, SAFE) || changed;
          else if (restMines === rest.length) {
            changed = settle(rest, MINE) || changed;
          }
        }
      }
    }
    if (!changed) break;
    constraints = reduce();
  }

  for (let i = 0; i < total; i++) {
    if (isUnknown(i) && fate[i] === MINE) minesLeft--;
  }

  // Frontier components, cells in breadth-first order so constraints close early.
  const byCell = new Map<number, Constraint[]>();
  for (const c of constraints) {
    for (const i of c.cells) {
      const list = byCell.get(i);
      if (list) list.push(c);
      else byCell.set(i, [c]);
    }
  }
  const groups: { cells: number[]; constraints: Constraint[] }[] = [];
  const grouped = new Set<number>();
  for (const start of byCell.keys()) {
    if (grouped.has(start)) continue;
    const order = [start];
    const owned = new Set<Constraint>();
    grouped.add(start);
    for (let q = 0; q < order.length; q++) {
      for (const c of byCell.get(order[q]) as Constraint[]) {
        owned.add(c);
        for (const i of c.cells) {
          if (!grouped.has(i)) {
            grouped.add(i);
            order.push(i);
          }
        }
      }
    }
    groups.push({ cells: order, constraints: [...owned] });
  }

  const unconstrained: number[] = [];
  for (let i = 0; i < total; i++) {
    if (isUnknown(i) && fate[i] === UNKNOWN && !byCell.has(i)) {
      unconstrained.push(i);
    }
  }

  let exact =
    depth === "expert" &&
    groups.every((g) => g.cells.length <= MAX_COMPONENT_CELLS);
  const components: Component[] = [];
  const budget = { nodes: 0, max: maxSearchNodes };
  for (const group of groups) {
    if (!exact) break;
    const component = enumerate(group.cells, group.constraints, budget);
    if (component) components.push(component);
    else exact = false;
  }

  const odds = new Map<number, number>();
  if (exact) {
    combine(components, unconstrained, minesLeft, total, fate, odds);
  } else if (minesLeft === 0) {
    // A zero mine counter is a proof anyone can read, not a guess at 0%.
    settle(unconstrained, SAFE);
  } else {
    heuristic(constraints, unconstrained, minesLeft, odds);
  }

  const safe: number[] = [];
  const mines: number[] = [];
  const risk = new Map<number, number>();
  for (let i = 0; i < total; i++) {
    if (fate[i] === MINE) mines.push(i);
    if (cells[i].state !== "hidden") continue;
    if (fate[i] === SAFE) safe.push(i);
    risk.set(
      i,
      fate[i] === SAFE ? 0 : fate[i] === MINE ? 1 : (odds.get(i) as number),
    );
  }
  return { safe, mines, risk, exact };
}

/** Counts every solution of one component by mine count, or null once the budget is spent. */
function enumerate(
  cells: number[],
  constraints: Constraint[],
  budget: { nodes: number; max: number },
): Component | null {
  const local = new Map(cells.map((cell, i) => [cell, i]));
  const ofCell: number[][] = cells.map(() => []);
  constraints.forEach((c, ci) => {
    for (const cell of c.cells) ofCell[local.get(cell) as number].push(ci);
  });
  const placed = constraints.map(() => 0);
  const unassigned = constraints.map((c) => c.cells.length);
  const assignment = cells.map(() => 0);
  const counts = new Array<number>(cells.length + 1).fill(0);
  const cellCounts = counts.map(() => new Array<number>(cells.length).fill(0));
  let mines = 0;

  const fits = (i: number) =>
    ofCell[i].every(
      (ci) =>
        placed[ci] <= constraints[ci].mines &&
        placed[ci] + unassigned[ci] >= constraints[ci].mines,
    );

  const visit = (depth: number): boolean => {
    if (++budget.nodes > budget.max) return false;
    if (depth === cells.length) {
      counts[mines]++;
      for (let i = 0; i < cells.length; i++) {
        if (assignment[i] === 1) cellCounts[mines][i]++;
      }
      return true;
    }
    for (const value of [0, 1]) {
      assignment[depth] = value;
      mines += value;
      for (const ci of ofCell[depth]) {
        placed[ci] += value;
        unassigned[ci]--;
      }
      const ok = !fits(depth) || visit(depth + 1);
      for (const ci of ofCell[depth]) {
        placed[ci] -= value;
        unassigned[ci]++;
      }
      mines -= value;
      if (!ok) return false;
    }
    return true;
  };

  return visit(0) ? { cells, counts, cellCounts } : null;
}

/**
 * Every placement consistent with the view is equally likely, so a component
 * solution with k mines, alongside the other components' R, is weighted by
 * C(F, M - k - R): the ways to put the remaining mines among the F
 * unconstrained cells. Weights stay in log space; C(256, 128) alone is ~1e76.
 */
function combine(
  components: Component[],
  unconstrained: number[],
  minesLeft: number,
  total: number,
  fate: number[],
  odds: Map<number, number>,
): void {
  const lnFact = [0];
  for (let n = 1; n <= total; n++) lnFact.push(lnFact[n - 1] + Math.log(n));
  const free = unconstrained.length;
  const lnWays = (rest: number) =>
    rest < 0 || rest > free
      ? -Infinity
      : lnFact[free] - lnFact[rest] - lnFact[free - rest];

  const logs = components.map((c) => c.counts.map(Math.log));
  const prefix: number[][] = [[0]];
  for (const l of logs) prefix.push(convolve(prefix[prefix.length - 1], l));
  const suffix: number[][] = new Array(logs.length + 1);
  suffix[logs.length] = [0];
  for (let c = logs.length - 1; c >= 0; c--) {
    suffix[c] = convolve(logs[c], suffix[c + 1]);
  }

  const all = prefix[logs.length];
  const weight = all.map((w, k) => w + lnWays(minesLeft - k));
  const lnTotal = weight.reduce(logAdd, -Infinity);

  if (free > 0) {
    let p = 0;
    let anySafe = false;
    let anyMine = false;
    weight.forEach((w, k) => {
      if (w === -Infinity) return;
      const rest = minesLeft - k;
      p += Math.exp(w - lnTotal) * (rest / free);
      if (rest < free) anySafe = true;
      if (rest > 0) anyMine = true;
    });
    const value = !anyMine ? 0 : !anySafe ? 1 : Math.min(p, 1);
    for (const i of unconstrained) {
      if (!anyMine) fate[i] = SAFE;
      else if (!anySafe) fate[i] = MINE;
      else odds.set(i, value);
    }
  }

  components.forEach((component, c) => {
    const others = convolve(prefix[c], suffix[c + 1]);
    const { cells, counts, cellCounts } = component;
    // share[k]: log weight of one k-mine solution of this component, over the total.
    const share = counts.map(
      (_, k) =>
        others.reduce(
          (acc, w, r) => logAdd(acc, w + lnWays(minesLeft - k - r)),
          -Infinity,
        ) - lnTotal,
    );
    cells.forEach((cell, i) => {
      let p = 0;
      let canBeSafe = false;
      let canBeMine = false;
      counts.forEach((count, k) => {
        if (count === 0 || share[k] === -Infinity) return;
        p += cellCounts[k][i] * Math.exp(share[k]);
        if (cellCounts[k][i] < count) canBeSafe = true;
        if (cellCounts[k][i] > 0) canBeMine = true;
      });
      if (!canBeMine) fate[cell] = SAFE;
      else if (!canBeSafe) fate[cell] = MINE;
      // Rounding can push a sum of exponentials a hair past 1.
      else odds.set(cell, Math.min(p, 1));
    });
  });
}

/** Without enumeration: each frontier cell takes its most crowded constraint, the rest the mean density. */
function heuristic(
  constraints: Constraint[],
  unconstrained: number[],
  minesLeft: number,
  odds: Map<number, number>,
): void {
  const frontier = new Map<number, number>();
  for (const c of constraints) {
    const density = c.mines / c.cells.length;
    for (const i of c.cells) {
      frontier.set(i, Math.max(frontier.get(i) ?? 0, density));
    }
  }
  const undetermined = frontier.size + unconstrained.length;
  for (const [i, p] of frontier) odds.set(i, p);
  for (const i of unconstrained) odds.set(i, minesLeft / undetermined);
}

function logAdd(a: number, b: number): number {
  if (a === -Infinity) return b;
  if (b === -Infinity) return a;
  const high = Math.max(a, b);
  return high + Math.log1p(Math.exp(-Math.abs(a - b)));
}

function convolve(a: number[], b: number[]): number[] {
  const out = new Array<number>(a.length + b.length - 1).fill(-Infinity);
  for (let i = 0; i < a.length; i++) {
    if (a[i] === -Infinity) continue;
    for (let j = 0; j < b.length; j++) {
      out[i + j] = logAdd(out[i + j], a[i] + b[j]);
    }
  }
  return out;
}
