"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import {
  INITIAL_AUTOPLAY_STATE,
  autoplayRules,
  inBoardSegment,
  nextStartAt,
  stepAutoplay,
} from "../lib/board-autoplay";
import type { GameLink } from "./useGameLink";
import type { VtuberShow } from "./useVtuberShow";

/** Runs the picked game on the live game process while the show is in a game segment. */
export function useBoardAutoplay({
  show,
  game,
}: {
  show: Pick<
    VtuberShow,
    "lifecycle" | "snapshot" | "plan" | "segmentStartedAt"
  >;
  game: Pick<GameLink, "task" | "start" | "cancelTask">;
}): void {
  const stateRef = useRef(INITIAL_AUTOPLAY_STATE);
  // Bumped by the delay timer, so the effect steps again when the wait ends.
  const [wake, setWake] = useState(0);
  // `stopping` already counts as off, so Stop cancels before the Director settles.
  const active =
    show.lifecycle === "running" && inBoardSegment(show.snapshot, show.plan);
  const rules = useMemo(() => autoplayRules(show.plan), [show.plan]);
  const { segmentStartedAt } = show;
  const { task, start, cancelTask } = game;

  // Re-runs on every task change; the controller emits one when a Start
  // settles, which is when an owed cancel can be sent.
  useEffect(() => {
    const now = Date.now();
    const step = stepAutoplay(stateRef.current, {
      active,
      task,
      now,
      rules,
      segmentStartedAt,
    });
    const { state } = step;
    stateRef.current = state;
    if (step.action === "start") start(step.round);
    else if (step.action === "cancel") cancelTask();

    const due = nextStartAt(state);
    if (!active || due === null || due <= now) return;
    const timer = setTimeout(() => setWake((n) => n + 1), due - now);
    return () => clearTimeout(timer);
  }, [active, task, start, cancelTask, wake, rules, segmentStartedAt]);
}
