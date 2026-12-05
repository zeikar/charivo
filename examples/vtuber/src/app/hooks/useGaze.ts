import { useEffect, useRef, type RefObject } from "react";

import type { GazeCoordinates } from "@charivo/core";
import type { GameViewFrame } from "../../game/protocol";
import { HARU_GAZE_ORIGIN } from "../lib/character";
import {
  createGazeTracker,
  gazeBoard,
  gazeToward,
  type GazeTarget,
} from "../lib/gaze";
import type { VtuberShow } from "./useVtuberShow";

const TICK_MS = 150;
/** A change of direction too small to show. */
const MIN_CHANGE = 0.02;

/** The middle of what a target is drawn as in the view on screen. */
function findTarget(target: GazeTarget) {
  if (target.kind === "camera") return null;
  // The operator page stays mounted under the broadcast picture.
  const root = document.querySelector("[data-gaze-root]") ?? document;
  const element = root.querySelector(
    target.kind === "cell"
      ? `[data-cell="${target.label}"]`
      : `[data-gaze="${target.kind}"]`,
  );
  if (!element) return null;
  const { left, top, width, height } = element.getBoundingClientRect();
  return { x: left + width / 2, y: top + height / 2 };
}

function direction(target: GazeTarget, stage: HTMLElement): GazeCoordinates {
  const point = findTarget(target);
  if (!point) return { x: 0, y: 0 };
  const box = stage.getBoundingClientRect();
  return gazeToward(
    {
      x: box.left + box.width * HARU_GAZE_ORIGIN.x,
      y: box.top + box.height * HARU_GAZE_ORIGIN.y,
    },
    point,
    // Against the broadcast picture's width, which puts the board's middle near
    // the full turn.
    Math.min(window.innerWidth, (window.innerHeight * 16) / 9) * 0.45,
  );
}

/** Turns Haru to what the show is about, for as long as one runs. */
export function useGaze({
  show,
  view,
  stageRef,
}: {
  show: VtuberShow;
  view: GameViewFrame | null;
  stageRef: RefObject<HTMLDivElement | null>;
}) {
  const { look, snapshot, status, log } = show;
  const running = snapshot?.status === "running";

  // Read by the tick, so it does not restart on every render.
  const latest = useRef({ snapshot, status, log, view });
  useEffect(() => {
    latest.current = { snapshot, status, log, view };
  });

  useEffect(() => {
    if (!running) return;
    const tracker = createGazeTracker();
    let looked: GazeCoordinates | null = null;

    const tick = () => {
      const stage = stageRef.current;
      if (!stage) return;
      const { snapshot, status, log, view } = latest.current;
      const target = tracker.step(Date.now(), {
        line: snapshot?.inFlight ?? null,
        speaking: status === "speaking",
        board: gazeBoard(view),
        entries: log.entries,
      });
      // Every tick: the same target moves when the view or the window changes.
      const next = direction(target, stage);
      if (
        looked &&
        Math.abs(looked.x - next.x) < MIN_CHANGE &&
        Math.abs(looked.y - next.y) < MIN_CHANGE
      ) {
        return;
      }
      looked = next;
      look(next);
    };

    tick();
    const timer = setInterval(tick, TICK_MS);
    return () => {
      clearInterval(timer);
      look(null);
    };
  }, [running, look, stageRef]);
}
