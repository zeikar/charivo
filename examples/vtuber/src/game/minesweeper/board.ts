// Pure Minesweeper rules. Imports nothing so the browser can load it too.

export type Difficulty = "beginner" | "intermediate";

export interface BoardConfig {
  cols: number;
  rows: number;
  mines: number;
  seed: number;
}

export const DIFFICULTIES: Record<
  Difficulty,
  { cols: number; rows: number; mines: number }
> = {
  beginner: { cols: 9, rows: 9, mines: 10 },
  intermediate: { cols: 16, rows: 16, mines: 40 },
};

export interface CellPos {
  col: number;
  row: number;
}

export type BoardAction =
  | { type: "reveal"; col: number; row: number }
  | { type: "flag"; col: number; row: number };

export type BoardStatus = "ready" | "playing" | "won" | "lost";

/** `mine` appears only after a loss, when the board is over and nothing is hidden. */
export type CellView =
  | { state: "hidden" }
  | { state: "flagged" }
  | { state: "open"; number: number }
  | { state: "mine" };

export interface BoardObservation {
  cols: number;
  rows: number;
  mines: number;
  status: BoardStatus;
  revision: number;
  /** Row-major: index is `row * cols + col`. */
  cells: CellView[];
}

export type BoardEvent =
  | {
      type: "opened";
      col: number;
      row: number;
      number: number;
      /** Total cells this reveal opened, the clicked one included. */
      cascade: number;
    }
  | { type: "flagged"; col: number; row: number; flagged: boolean }
  | { type: "boom"; col: number; row: number }
  | { type: "won" };

export type RejectReason =
  | "out-of-range"
  | "already-open"
  | "flagged"
  | "not-flaggable"
  | "ended";

export type ApplyResult =
  | { ok: true; events: BoardEvent[] }
  | { ok: false; reason: RejectReason };

export interface Board {
  view(): BoardObservation;
  apply(action: BoardAction): ApplyResult;
}

/** mulberry32: a small seeded PRNG returning floats in [0, 1). */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Column letter then 1-based row: column 3, row 3 (0-based) is "D4". */
export function cellLabel(col: number, row: number): string {
  return `${String.fromCharCode(65 + col)}${row + 1}`;
}

export function parseCellLabel(label: string): CellPos | null {
  const match = /^([A-Za-z])([1-9][0-9]*)$/.exec(label.trim());
  if (!match) return null;
  return {
    col: match[1].toUpperCase().charCodeAt(0) - 65,
    row: Number(match[2]) - 1,
  };
}

// The first click and its eight neighbours never hold a mine.
const FIRST_CLICK_EXCLUSION = 9;

export function createBoard(config: BoardConfig): Board {
  const { cols, rows, mines, seed } = config;
  const total = cols * rows;
  if (mines < 0 || mines > total - FIRST_CLICK_EXCLUSION) {
    throw new RangeError(
      `${mines} mines do not fit on ${cols}x${rows} outside a 3x3 first-click area`,
    );
  }

  const rng = createRng(seed);
  const isMine = new Array<boolean>(total).fill(false);
  const adjacent = new Array<number>(total).fill(0);
  const opened = new Array<boolean>(total).fill(false);
  const flagged = new Array<boolean>(total).fill(false);
  let placed = false;
  let openedCount = 0;
  let status: BoardStatus = "ready";
  let revision = 0;

  const inRange = (col: number, row: number) =>
    Number.isInteger(col) &&
    Number.isInteger(row) &&
    col >= 0 &&
    col < cols &&
    row >= 0 &&
    row < rows;

  const neighbours = (index: number): number[] => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const out: number[] = [];
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if ((dr !== 0 || dc !== 0) && inRange(col + dc, row + dr)) {
          out.push((row + dr) * cols + col + dc);
        }
      }
    }
    return out;
  };

  const placeMines = (firstIndex: number) => {
    const excluded = new Set([firstIndex, ...neighbours(firstIndex)]);
    const candidates: number[] = [];
    for (let i = 0; i < total; i++) {
      if (!excluded.has(i)) candidates.push(i);
    }
    // Partial Fisher-Yates: the first `mines` entries are the mine cells.
    for (let i = 0; i < mines; i++) {
      const j = i + Math.floor(rng() * (candidates.length - i));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
      isMine[candidates[i]] = true;
    }
    for (let i = 0; i < total; i++) {
      adjacent[i] = neighbours(i).filter((n) => isMine[n]).length;
    }
    placed = true;
  };

  const view = (): BoardObservation => ({
    cols,
    rows,
    mines,
    status,
    revision,
    cells: Array.from({ length: total }, (_, i): CellView => {
      if (opened[i]) return { state: "open", number: adjacent[i] };
      if (status === "lost" && isMine[i]) return { state: "mine" };
      return flagged[i] ? { state: "flagged" } : { state: "hidden" };
    }),
  });

  const apply = (action: BoardAction): ApplyResult => {
    if (status === "won" || status === "lost") {
      return { ok: false, reason: "ended" };
    }
    if (!inRange(action.col, action.row)) {
      return { ok: false, reason: "out-of-range" };
    }
    const index = action.row * cols + action.col;
    if (opened[index]) {
      return {
        ok: false,
        reason: action.type === "reveal" ? "already-open" : "not-flaggable",
      };
    }

    if (action.type === "flag") {
      flagged[index] = !flagged[index];
      revision++;
      return {
        ok: true,
        events: [
          {
            type: "flagged",
            col: action.col,
            row: action.row,
            flagged: flagged[index],
          },
        ],
      };
    }

    if (flagged[index]) return { ok: false, reason: "flagged" };

    if (!placed) placeMines(index);
    status = "playing";
    revision++;

    if (isMine[index]) {
      status = "lost";
      return {
        ok: true,
        events: [{ type: "boom", col: action.col, row: action.row }],
      };
    }

    let cascade = 0;
    const queue = [index];
    opened[index] = true;
    while (queue.length > 0) {
      const current = queue.pop() as number;
      cascade++;
      openedCount++;
      if (adjacent[current] !== 0) continue;
      for (const n of neighbours(current)) {
        if (!opened[n] && !flagged[n]) {
          opened[n] = true;
          queue.push(n);
        }
      }
    }

    const events: BoardEvent[] = [
      {
        type: "opened",
        col: action.col,
        row: action.row,
        number: adjacent[index],
        cascade,
      },
    ];
    if (openedCount === total - mines) {
      status = "won";
      events.push({ type: "won" });
    }
    return { ok: true, events };
  };

  return { view, apply };
}
