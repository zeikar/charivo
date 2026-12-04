import type { CSSProperties } from "react";

import { cellLabel, DIFFICULTIES } from "../../game/minesweeper/board";
import type { GameBoardFrame } from "../../game/protocol";

export const STATUS_LABELS: Record<GameBoardFrame["status"], string> = {
  playing: "Playing",
  won: "Won",
  lost: "Lost",
  canceled: "Canceled",
};

const STATUS_TONES: Record<GameBoardFrame["status"], string> = {
  playing: "text-gray-900",
  won: "text-emerald-700",
  lost: "text-red-600",
  canceled: "text-gray-500",
};

// The classic Minesweeper number colours, darkened where white needs it.
const NUMBER_TONES = [
  "",
  "text-blue-600",
  "text-green-700",
  "text-red-600",
  "text-indigo-900",
  "text-rose-900",
  "text-teal-700",
  "text-gray-900",
  "text-gray-500",
];

// Hidden and flagged cells look raised; open cells are flat.
const RAISED =
  "bg-(--cell-hidden) shadow-[inset_1.5px_1.5px_0_rgba(255,255,255,0.9),inset_-1.5px_-1.5px_0_rgba(0,0,0,0.13)]";

export function difficultyName({ cols, rows, mines }: GameBoardFrame): string {
  for (const [name, config] of Object.entries(DIFFICULTIES)) {
    if (
      config.cols === cols &&
      config.rows === rows &&
      config.mines === mines
    ) {
      return name[0].toUpperCase() + name.slice(1);
    }
  }
  return `${cols}x${rows}`;
}

export function describeMines(board: GameBoardFrame): string {
  // A lost board shows every mine, flagged or not, so its flags are gone.
  if (board.status === "lost") return `${board.mines} mines`;
  let flags = 0;
  for (const cell of board.cells) if (cell === "F") flags += 1;
  return `${board.mines - flags} mines left`;
}

function describeCell(cell: string): string {
  if (cell === ".") return "hidden";
  if (cell === "F") return "flagged";
  if (cell === "*") return "mine";
  if (cell === "0") return "blank";
  return cell;
}

function Flag() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="h-[1.05em] w-[1.05em]">
      <path d="M5 2.5v11" stroke="#1f2937" strokeWidth="1.6" />
      <path d="M5.8 2.6 12.6 5.4 5.8 8.2Z" fill="#dc2626" />
      <path d="M3 13.5h5" stroke="#1f2937" strokeWidth="1.6" />
    </svg>
  );
}

function Mine() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="h-[1.05em] w-[1.05em]">
      <path
        d="M8 1.8v12.4M1.8 8h12.4M3.6 3.6l8.8 8.8M12.4 3.6l-8.8 8.8"
        stroke="#111827"
        strokeWidth="1.4"
      />
      <circle cx="8" cy="8" r="4" fill="#111827" />
      <circle cx="6.6" cy="6.6" r="1.1" fill="#fff" />
    </svg>
  );
}

function Cell({ cell, pending }: { cell: string; pending: boolean }) {
  let look: string;
  let content = null;
  if (cell === ".") {
    look = RAISED;
  } else if (cell === "F") {
    look = RAISED;
    content = <Flag />;
  } else if (cell === "*") {
    look = "bg-red-100";
    content = <Mine />;
  } else {
    look = `bg-(--cell-open) font-bold ${NUMBER_TONES[Number(cell)]}`;
    content = cell === "0" ? null : cell;
  }
  return (
    <div
      className={`relative flex aspect-square items-center justify-center leading-none ${look}`}
    >
      {content}
      {pending && (
        // A ring plus a target dot: the shape marks the cell without colour.
        <span
          aria-hidden
          className="absolute inset-0 z-10 flex items-center justify-center rounded-[3px] shadow-(--pick-shadow) ring-[3px] ring-inset ring-(--pick)"
        >
          <span className="h-[32%] w-[32%] rounded-full border-2 border-(--pick) bg-(--pick-dot)" />
        </span>
      )}
    </div>
  );
}

const CELL_COLORS = {
  "--cell-hidden": "#e5e7eb",
  "--cell-open": "#ffffff",
  "--pick": "#2563eb",
  "--pick-dot": "#ffffff",
  // Not `none`, which would void the ring it shares a box-shadow with.
  "--pick-shadow": "0 0 #0000",
} as CSSProperties;

function Board({ board }: { board: GameBoardFrame }) {
  const { cols, rows } = board;
  // A cell is at most 3rem on a small board and 2.25rem on a large one; below
  // that it shrinks with the card.
  const cellMax = cols <= 9 ? 3 : 2.25;
  // --board-fit, used beside the stage only, is the width at which the card is
  // as tall as the stage (its lg height in Stage.tsx): 6.5rem is the card's
  // header, padding and column letters, 1.5rem the row numbers.
  const boardStyle = {
    "--board-max": `calc(1.5rem + ${cols * cellMax}rem + ${cols + 1}px)`,
    "--board-fit": `calc((max(20rem, min(62vh, 36rem)) - 6.5rem) * ${cols / rows} + 1.5rem)`,
    ...CELL_COLORS,
  } as CSSProperties;
  return (
    <BoardGrid
      board={board}
      // About 60% of a cell's width, from the cells' container width.
      cellFontSize={`min(${cellMax * 0.55}rem, ${60 / cols}cqw)`}
      className="mx-auto w-full max-w-(--board-max) grid-cols-[1.125rem_minmax(0,1fr)] text-[11px] text-gray-500 sm:grid-cols-[1.5rem_minmax(0,1fr)] sm:text-xs xl:max-w-[min(var(--board-max),var(--board-fit))]"
      style={boardStyle}
    />
  );
}

/**
 * The labelled cells. The caller sizes them and sets the colour variables the
 * cells read (`CELL_COLORS` lists them).
 */
export function BoardGrid({
  board,
  cellFontSize,
  className,
  style,
}: {
  board: GameBoardFrame;
  cellFontSize: string;
  className: string;
  style?: CSSProperties;
}) {
  const { cols, rows } = board;
  const colIndexes = Array.from({ length: cols }, (_, col) => col);
  const rowIndexes = Array.from({ length: rows }, (_, row) => row);
  const columns = `repeat(${cols}, minmax(0, 1fr))`;
  return (
    <div className={`grid font-medium ${className}`} style={style}>
      {/* The labels repeat what each cell's name says, so they are hidden from
          assistive technology. */}
      <span aria-hidden />
      <div
        aria-hidden
        className="grid gap-px px-px pb-1 text-center"
        style={{ gridTemplateColumns: columns }}
      >
        {colIndexes.map((col) => (
          <span key={col}>{cellLabel(col, 0).slice(0, 1)}</span>
        ))}
      </div>
      <div
        aria-hidden
        className="grid gap-px py-px pr-0.5 text-right tabular-nums sm:pr-1.5"
        style={{ gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}
      >
        {rowIndexes.map((row) => (
          <span key={row} className="flex items-center justify-end">
            {row + 1}
          </span>
        ))}
      </div>
      <div className="@container min-w-0">
        <div
          role="group"
          data-gaze="board"
          aria-label={`Board, ${cols} columns by ${rows} rows`}
          className="grid gap-px overflow-hidden rounded-md border border-gray-300 bg-gray-300"
          style={{ fontSize: cellFontSize, gridTemplateColumns: columns }}
        >
          {rowIndexes.map((row) =>
            colIndexes.map((col) => {
              const label = cellLabel(col, row);
              const cell = board.cells[row * cols + col];
              const pending = board.pending === label;
              return (
                <div
                  key={label}
                  role="img"
                  aria-label={`${label} ${describeCell(cell)}${pending ? ", next pick" : ""}`}
                  data-cell={label}
                >
                  <Cell cell={cell} pending={pending} />
                </div>
              );
            }),
          )}
        </div>
      </div>
    </div>
  );
}

/** Stateless: everything it shows comes from the latest board frame. */
export function BoardView({ board }: { board: GameBoardFrame | null }) {
  // Below sm the card drops most of its side padding, so the cells get the width.
  return (
    <section
      aria-label="Minesweeper board"
      className="flex min-w-0 flex-col rounded-xl border border-gray-200 bg-white"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-gray-200 px-4 py-3">
        {/* Always mounted, so a change of status is announced. */}
        <p role="status" className="text-base font-semibold text-gray-900">
          {board ? (
            <>
              {difficultyName(board)} · {describeMines(board)} ·{" "}
              <span className={STATUS_TONES[board.status]}>
                {STATUS_LABELS[board.status]}
              </span>
            </>
          ) : (
            "No board"
          )}
        </p>
        {board?.pending && (
          <span className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 ring-1 ring-blue-200">
            <span
              aria-hidden
              className="h-2.5 w-2.5 rounded-full border-2 border-blue-600 bg-white"
            />
            Next pick {board.pending}
          </span>
        )}
      </div>

      <div className="flex flex-1 items-start px-1 py-4 sm:px-4">
        {board ? (
          <Board board={board} />
        ) : (
          <div className="mx-3 flex min-h-48 w-full flex-col items-center justify-center rounded-lg border border-dashed border-gray-300 px-6 py-8 text-center sm:mx-0">
            <p className="max-w-56 text-sm leading-relaxed text-gray-500">
              Turn on Live game in the Director panel, then start a board.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
