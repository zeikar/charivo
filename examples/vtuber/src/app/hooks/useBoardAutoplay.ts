"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import {
  INITIAL_AUTOPLAY_STATE,
  autoplayControls,
  autoplayRules,
  nextStartAt,
  REST_NOTE_REFRESH_MS,
  restAfterState,
  stepAutoplay,
  type AutoplayRules,
} from "../lib/board-autoplay";
import type { GameViewFrame } from "../../game/protocol";
import { GAMES, gameOfPlan } from "../lib/games";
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
  game: Pick<
    GameLink,
    "task" | "status" | "start" | "cancelTask" | "noteState" | "followState"
  >;
}): void {
  const stateRef = useRef(INITIAL_AUTOPLAY_STATE);
  // Bumped by the delay timer, so the effect steps again when the wait ends.
  const [wake, setWake] = useState(0);
  // What the state follower reads when a game state arrives, between renders.
  const followedRef = useRef<{
    active: boolean;
    rules: AutoplayRules | null;
    segmentStartedAt: number | null;
    restNote: string | null;
  }>({ active: false, rules: null, segmentStartedAt: null, restNote: null });
  // The game rests for the segment: its rest note was written and no task has
  // started since, so the note is written again before the history drops it.
  const restingRef = useRef(false);
  // The latest ended frame and when the follower first read it, so the next
  // deck's wait runs from it; the fit is checked when Start is sent.
  const endedRef = useRef<{ view: GameViewFrame; at: number } | null>(null);
  // `stopping` already counts as off, so Stop cancels before the Director settles.
  const active = autoplayControls(show.lifecycle, show.snapshot, show.plan);
  const rules = useMemo(() => autoplayRules(show.plan), [show.plan]);
  const gameId = gameOfPlan(show.plan);
  const restNote = gameId === null ? null : GAMES[gameId].restNote;
  const { segmentStartedAt } = show;
  const { task, status, start, cancelTask, noteState, followState } = game;
  const connected = status === "connected";

  // Re-runs on every task change; the controller emits one when a Start
  // settles, which is when an owed cancel can be sent.
  useEffect(() => {
    followedRef.current = { active, rules, segmentStartedAt, restNote };
    const now = Date.now();
    const step = stepAutoplay(stateRef.current, {
      active,
      task,
      now,
      rules,
      segmentStartedAt,
      endedAt: endedRef.current?.at ?? null,
    });
    const { state } = step;
    stateRef.current = state;
    if (!active || step.action === "start") restingRef.current = false;
    if (step.action === "start") start(step.round);
    else if (step.action === "cancel") cancelTask();
    // A start refused after the follower found room; the link skips a repeat.
    else if (step.action === "rest" && restNote !== null) {
      restingRef.current = true;
      noteState(restNote);
    }

    const due = nextStartAt(state);
    if (!active || due === null || due <= now) return;
    const timer = setTimeout(() => setWake((n) => n + 1), due - now);
    return () => clearTimeout(timer);
  }, [
    active,
    task,
    start,
    cancelTask,
    wake,
    rules,
    segmentStartedAt,
    restNote,
    noteState,
  ]);

  useEffect(() => {
    // Offline, the game source's own note holds the slot; it is not written over.
    if (!active || restNote === null || !connected) return;
    const timer = setInterval(() => {
      if (restingRef.current) noteState(restNote, { force: true });
    }, REST_NOTE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, connected, restNote, noteState]);

  // The note goes right behind the deck's last state, in the call that
  // delivers it, so the game's state can never land after it.
  useEffect(() => {
    followState((view) => {
      const { restNote: note, ...input } = followedRef.current;
      const now = Date.now();
      if (
        view === null ||
        view.status === "playing" ||
        view.type !== input.rules?.viewType
      ) {
        endedRef.current = null;
      } else if (endedRef.current?.view !== view) {
        endedRef.current = { view, at: now };
      }
      const rests =
        note !== null &&
        restAfterState({
          ...input,
          view,
          now,
          tracked: stateRef.current.playedTaskId !== null,
        });
      restingRef.current = rests;
      return rests ? note : null;
    });
    return () => followState(null);
  }, [followState]);
}
