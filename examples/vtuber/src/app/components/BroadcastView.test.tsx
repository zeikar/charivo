import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DirectorLogEntry, DirectorSnapshot } from "../../director";
import type { GameBoardFrame, GameHiLoFrame } from "../../game/protocol";
import {
  HIGH_LOW_SEGMENT,
  HIGH_LOW_SHOW_PLAN,
  MINESWEEPER_SEGMENT,
  MINESWEEPER_SHOW_PLAN,
} from "../lib/show-plan";
import { BroadcastView } from "./BroadcastView";

const BOARD: GameBoardFrame = {
  type: "board",
  rev: 1,
  cols: 9,
  rows: 9,
  mines: 10,
  cells: ".".repeat(81),
  status: "playing",
  pending: "D4",
};

const DECK: GameHiLoFrame = {
  type: "hilo",
  rev: 3,
  status: "playing",
  run: 2,
  left: 41,
  calls: 41,
  card: "9C",
  higher: 20,
  lower: 18,
  ifHigher: 205,
  ifLower: 228,
  rungs: [],
  banked: 1_180,
  trail: [],
  pending: "higher",
};

const RUNNING = { status: "running", segmentIndex: 1 } as DirectorSnapshot;

function chat(viewer: string, text: string, highlighted = false) {
  return {
    kind: "decision",
    event: { kind: "chat", viewer, text, highlighted },
    decision: { kind: "ignore", reason: "viewer-cooldown" },
  } as unknown as DirectorLogEntry;
}

function render(props: Partial<ComponentProps<typeof BroadcastView>> = {}) {
  return renderToStaticMarkup(
    <BroadcastView
      scene="game"
      view={BOARD}
      snapshot={RUNNING}
      plan={MINESWEEPER_SHOW_PLAN}
      log={{ entries: [], dropped: 0 }}
      caption=""
      onExit={() => {}}
      {...props}
    />,
  );
}

describe("BroadcastView", () => {
  it("shows the board, its state and the segment in the game scene", () => {
    const html = render();
    expect(html).toContain(MINESWEEPER_SEGMENT.title);
    expect(html).toContain("Beginner, 10 mines left");
    expect(html).toContain("D4 hidden, next pick");
  });

  it("shows no board in the talk scene, even if there is one", () => {
    const html = render({ scene: "talk" });
    expect(html).toContain(MINESWEEPER_SEGMENT.title);
    expect(html).not.toContain("mines left");
  });

  it("shows the High-Low table and the segment in the game scene", () => {
    const html = render({ view: DECK, plan: HIGH_LOW_SHOW_PLAN });
    expect(html).toContain(HIGH_LOW_SEGMENT.title);
    expect(html).toContain('aria-label="High-Low deck"');
    expect(html).toContain("Run 2, 41 calls left");
    expect(html).toContain("Higher?");
    expect(html).not.toContain("Minesweeper board");
  });

  it("reads a deck that ended with cards unseen as no calls left", () => {
    const html = render({
      view: {
        ...DECK,
        status: "over",
        calls: 1,
        drawn: "KD",
        outcome: "correct",
      },
      plan: HIGH_LOW_SHOW_PLAN,
    });
    expect(html).toContain("Run 2, no calls left");
  });

  it("falls back to the game's name with no segment to name", () => {
    expect(render({ view: DECK, snapshot: null })).toContain(">High-Low</h1>");
  });

  it("shows nothing of the High-Low table in the talk scene", () => {
    const html = render({
      scene: "talk",
      view: DECK,
      plan: HIGH_LOW_SHOW_PLAN,
    });
    expect(html).toContain(HIGH_LOW_SEGMENT.title);
    expect(html).not.toContain("High-Low deck");
    expect(html).not.toContain("calls left");
    expect(html).not.toContain('data-cell="next"');
  });

  it("names no segment while no show runs", () => {
    expect(render({ scene: "talk", view: null, snapshot: null })).not.toContain(
      "<h1",
    );
  });

  it("shows what viewers wrote, not what the Director made of it", () => {
    const html = render({
      log: {
        entries: [chat("Mika", "hi haru"), chat("Yui", "good luck", true)],
        dropped: 0,
      },
    });
    expect(html).toContain("hi haru");
    expect(html).toContain("Super chat");
    expect(html).not.toContain("Ignored");
  });

  it("subtitles her line, and shows no bar without one", () => {
    expect(render({ caption: "Wish me luck!" })).toContain("Wish me luck!");
    expect(render()).not.toContain("Haru");
  });

  it("takes the last line off once the show is over", () => {
    const snapshot = { ...RUNNING, status: "stopped" } as DirectorSnapshot;
    expect(render({ caption: "Wish me luck!", snapshot })).not.toContain(
      "Wish me luck!",
    );
  });
});
