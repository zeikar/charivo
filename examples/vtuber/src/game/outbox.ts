// The outbox: every frame the game sends, and all of the game's timing. It
// stamps notifies with their id and sentAt, validates each frame before it
// leaves, and paces spoken notifies with a margin over the Director's own
// cooldowns, so a sent result is never refused for arriving too soon. The
// match waits on it for its move cadence, cascade pause and guess hold.

import { parseGameFrame } from "./protocol.ts";
import type { GameBoardFrame, GameNotifyMessage } from "./protocol.ts";
import type { NotifyDraft, SalienceCandidate } from "./salience.ts";

export interface OutboxTiming {
  /** Between certain moves. */
  moveCadenceMs: number;
  /** Extra wait after a big cascade. */
  cascadePauseMs: number;
  /** Bounds for the play style's hesitation before a guess is revealed. */
  guessHoldMinMs: number;
  guessHoldMaxMs: number;
  /** The least time the pending-cell highlight is shown before the reveal. */
  pendingMinShowMs: number;
  /** A non-`high` notify waits this long after the last spoken notify; above the Director's 10 s agent cooldown. */
  spokenGapMs: number;
  /** A `high` notify waits this long after the last `high`; above the Director's 15 s interrupt cooldown. */
  highGapMs: number;
  /** Between face-only reflexes. */
  reflexGapMs: number;
  /** Between `state` context frames. */
  stateGapMs: number;
}

export const DEFAULT_OUTBOX_TIMING: OutboxTiming = {
  moveCadenceMs: 1_200,
  cascadePauseMs: 2_000,
  guessHoldMinMs: 2_000,
  guessHoldMaxMs: 3_000,
  pendingMinShowMs: 1_000,
  spokenGapMs: 11_000,
  highGapMs: 16_000,
  reflexGapMs: 4_000,
  stateGapMs: 3_000,
};

export interface OutboxOptions {
  /** Receives each serialized frame that passed validation. */
  send: (raw: string) => void;
  now: () => number;
  newId: () => string;
  timing?: Partial<OutboxTiming>;
}

export interface Outbox {
  readonly timing: OutboxTiming;
  /** Sends the best candidate when its gap allows, else holds it if it beats the held one. */
  offer(candidates: readonly SalienceCandidate[]): void;
  /** A face-only notify: sent when the reflex gap allows, else dropped. */
  reflex(draft: NotifyDraft): void;
  /** The `state` context: latest wins, at most one per state gap. */
  state(text: string): void;
  board(frame: GameBoardFrame): void;
  /** The last board frame sent, serialized, or null before the first. */
  lastBoard(): string | null;
  /** Resolves after `ms`; rejects with the signal's reason once it aborts. */
  wait(ms: number, signal: AbortSignal): Promise<void>;
  /** Drops the held candidate and the coalesced state; the last-sent times stay. */
  reset(): void;
}

export function createOutbox({
  send,
  now,
  newId,
  timing: overrides,
}: OutboxOptions): Outbox {
  const timing: OutboxTiming = { ...DEFAULT_OUTBOX_TIMING, ...overrides };
  let lastSpokenAt: number | null = null;
  let lastHighAt: number | null = null;
  let lastReflexAt: number | null = null;
  let lastStateAt: number | null = null;
  let held: SalienceCandidate | null = null;
  let heldTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingState: string | null = null;
  let stateTimer: ReturnType<typeof setTimeout> | null = null;
  let lastBoardRaw: string | null = null;

  /** Serializes, validates and sends; returns what was sent, or null when the frame was dropped. */
  function emit(frame: object): string | null {
    const raw = JSON.stringify(frame);
    const result = parseGameFrame(raw);
    if (!result.success) {
      // The reason names the failing field only, never the frame's text.
      console.error(`Game outbox dropped an invalid frame: ${result.reason}`);
      return null;
    }
    send(raw);
    return raw;
  }

  function notify(draft: NotifyDraft): boolean {
    const message: GameNotifyMessage = {
      ...draft,
      type: "notify",
      id: newId(),
      sentAt: now(),
    };
    return emit(message) !== null;
  }

  /** When a draft of this urgency may next be sent. */
  function spokenOpensAt(draft: NotifyDraft): number {
    if (draft.urgency === "high") {
      return lastHighAt === null ? -Infinity : lastHighAt + timing.highGapMs;
    }
    return lastSpokenAt === null
      ? -Infinity
      : lastSpokenAt + timing.spokenGapMs;
  }

  function sendStateNow(text: string): void {
    if (stateTimer !== null) clearTimeout(stateTimer);
    stateTimer = null;
    pendingState = null;
    if (emit({ type: "context", key: "state", text }) !== null) {
      lastStateAt = now();
    }
  }

  function sendSpoken(draft: NotifyDraft): void {
    // A line must not start against the previous move's context.
    if (pendingState !== null) sendStateNow(pendingState);
    if (!notify(draft)) return;
    const at = now();
    lastSpokenAt = at;
    if (draft.urgency === "high") lastHighAt = at;
  }

  function clearHeld(): void {
    if (heldTimer !== null) clearTimeout(heldTimer);
    heldTimer = null;
    held = null;
  }

  function hold(candidate: SalienceCandidate, opensAt: number): void {
    clearHeld();
    held = candidate;
    heldTimer = setTimeout(
      () => {
        heldTimer = null;
        held = null;
        sendSpoken(candidate.draft);
      },
      Math.max(0, opensAt - now()),
    );
  }

  return {
    timing,

    offer(candidates) {
      let best: SalienceCandidate | null = held;
      for (const candidate of candidates) {
        if (best === null || candidate.score > best.score) best = candidate;
      }
      if (best === null || best === held) return;
      const opensAt = spokenOpensAt(best.draft);
      if (now() >= opensAt) {
        // Only the best is kept: a lower held one is old news by now.
        clearHeld();
        sendSpoken(best.draft);
      } else {
        hold(best, opensAt);
      }
    },

    reflex(draft) {
      const at = now();
      if (lastReflexAt !== null && at - lastReflexAt < timing.reflexGapMs) {
        return;
      }
      if (notify(draft)) lastReflexAt = at;
    },

    state(text) {
      const at = now();
      const opensAt =
        lastStateAt === null ? -Infinity : lastStateAt + timing.stateGapMs;
      if (at >= opensAt) {
        sendStateNow(text);
        return;
      }
      pendingState = text;
      stateTimer ??= setTimeout(() => {
        stateTimer = null;
        if (pendingState !== null) sendStateNow(pendingState);
      }, opensAt - at);
    },

    board(frame) {
      const raw = emit(frame);
      if (raw !== null) lastBoardRaw = raw;
    },

    lastBoard() {
      return lastBoardRaw;
    },

    wait(ms, signal) {
      return new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          reject(signal.reason);
        };
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        }, ms);
        signal.addEventListener("abort", onAbort, { once: true });
      });
    },

    reset() {
      clearHeld();
      if (stateTimer !== null) clearTimeout(stateTimer);
      stateTimer = null;
      pendingState = null;
    },
  };
}
