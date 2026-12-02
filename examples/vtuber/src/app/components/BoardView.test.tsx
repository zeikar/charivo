import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { GameBoardFrame } from "../../game/protocol";
import { BoardView } from "./BoardView";

const CELLS = 9 * 9;

/** A beginner board whose first cells are `start`, the rest blank. */
function frame(
  start: string,
  rest: Partial<GameBoardFrame> = {},
): GameBoardFrame {
  return {
    type: "board",
    rev: 1,
    cols: 9,
    rows: 9,
    mines: 10,
    cells: start.padEnd(CELLS, "0"),
    status: "playing",
    ...rest,
  };
}

function render(board: GameBoardFrame) {
  const html = renderToStaticMarkup(<BoardView board={board} />);
  const status = /<p role="status"[^>]*>(.*?)<\/p>/.exec(html)?.[1] ?? "";
  return {
    html,
    // The text between tags, collected rather than stripped out.
    status: [...status.matchAll(/(?:^|>)([^<]*)/g)]
      .map((match) => match[1])
      .join(""),
    labels: [...html.matchAll(/role="img" aria-label="([^"]*)"/g)].map(
      (match) => match[1],
    ),
  };
}

describe("BoardView", () => {
  it("names every cell by its label and what it shows", () => {
    const { labels } = render(frame(".F*3"));
    expect(labels).toHaveLength(CELLS);
    expect(labels.slice(0, 5)).toEqual([
      "A1 hidden",
      "B1 flagged",
      "C1 mine",
      "D1 3",
      "E1 blank",
    ]);
    expect(labels.at(-1)).toBe("I9 blank");
  });

  it("counts a won board's flags down to no mines left", () => {
    const { status, labels } = render(frame("F".repeat(10), { status: "won" }));
    expect(status).toBe("Beginner · 0 mines left · Won");
    expect(labels.filter((label) => label.endsWith(" flagged"))).toHaveLength(
      10,
    );
    expect(labels.some((label) => label.endsWith(" hidden"))).toBe(false);
  });

  it("counts the unflagged mines while a board is played", () => {
    expect(render(frame("FFF...")).status).toBe(
      "Beginner · 7 mines left · Playing",
    );
  });

  it("shows a lost board's whole mine count", () => {
    expect(render(frame("*".repeat(10), { status: "lost" })).status).toBe(
      "Beginner · 10 mines · Lost",
    );
  });

  it("marks the pending cell by name and by shape, not by colour alone", () => {
    const { html, labels } = render(frame("....", { pending: "D1" }));
    expect(labels[3]).toBe("D1 hidden, next pick");
    expect(labels.filter((label) => label.includes("next pick"))).toHaveLength(
      1,
    );
    expect(html).toMatch(
      /ring-\[3px\][^>]*><span class="[^"]*rounded-full border-2/,
    );
  });
});
