"use client";

import { useEffect, useRef, useState } from "react";

import {
  INITIAL_AUTOPLAY_STATE,
  inBoardSegment,
  nextStartAt,
  stepAutoplay,
} from "../lib/board-autoplay";
import type { GameLink } from "./useGameLink";
import type { VtuberShow } from "./useVtuberShow";

/** Runs boards on the live game while the show is in its Minesweeper segment. */
export function useBoardAutoplay({
  show,
  game,
}: {
  show: Pick<VtuberShow, "lifecycle" | "snapshot" | "plan">;
  game: Pick<GameLink, "task" | "startBoard" | "cancelTask">;
}): void {
  const stateRef = useRef(INITIAL_AUTOPLAY_STATE);
  // Bumped by the delay timer, so the effect steps again when the wait ends.
  const [wake, setWake] = useState(0);
  // `stopping` already counts as off, so Stop cancels before the Director settles.
  const active =
    show.lifecycle === "running" && inBoardSegment(show.snapshot, show.plan);
  const { task, startBoard, cancelTask } = game;

  // Re-runs on every task change; the controller emits one when a Start
  // settles, which is when an owed cancel can be sent.
  useEffect(() => {
    const now = Date.now();
    const { state, action } = stepAutoplay(stateRef.current, {
      active,
      task,
      now,
    });
    stateRef.current = state;
    if (action === "start") startBoard();
    else if (action === "cancel") cancelTask();

    const due = nextStartAt(state);
    if (!active || due === null || due <= now) return;
    const timer = setTimeout(() => setWake((n) => n + 1), due - now);
    return () => clearTimeout(timer);
  }, [active, task, startBoard, cancelTask, wake]);
}
