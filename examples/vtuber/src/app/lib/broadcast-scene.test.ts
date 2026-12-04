import { describe, expect, it } from "vitest";
import type { DirectorSnapshot } from "../../director";
import { broadcastScene } from "./broadcast-scene";
import { MINESWEEPER_SHOW_PLAN } from "./show-plan";

const at = (segmentIndex: number | null, status = "running") =>
  ({ status, segmentIndex }) as DirectorSnapshot;
const ENDING = MINESWEEPER_SHOW_PLAN.segments.length - 1;

describe("broadcastScene", () => {
  it.each([
    ["no board", false, at(1), "talk"],
    ["a board in its segment", true, at(1), "game"],
    ["a board with no show", true, null, "game"],
    ["a board during the goodbye", true, at(ENDING), "talk"],
    ["a board after the goodbye", true, at(ENDING, "finished"), "talk"],
    ["a board after a Stop", true, at(1, "stopped"), "game"],
    ["a board before the first segment", true, at(null), "game"],
  ] as const)("%s", (_, hasBoard, snapshot, scene) => {
    expect(broadcastScene(hasBoard, snapshot, MINESWEEPER_SHOW_PLAN)).toBe(
      scene,
    );
  });
});
