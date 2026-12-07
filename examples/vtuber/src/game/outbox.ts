// The outbox: every frame the game sends, and all of the game's timing. It
// stamps notifies with their id and sentAt, validates each frame before it
// leaves, and paces routine spoken notifies by the spoken gap, how often
// Minesweeper offers routine commentary. A gated notify, a line the game
// waits for, is sent at once whatever its urgency. While a show listens, the
// outbox follows each spoken notify it sends through the show's line reports
// and owns the wait for each gated one, bounded by its own timers; a `toEnd`
// line has no speak bound and is waited for until it is over. It also keeps
// each show's report of its floor, so a move can wait for a quiet one. The
// match waits on it for its move cadence, cascade pause, guess hold and those
// lines.

import { parseGameFrame } from "./protocol.ts";
import type { GameNotifyMessage, GameViewFrame } from "./protocol.ts";
import type { NotifyDraft, SalienceCandidate } from "./lines.ts";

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
  /** A routine notify waits this long after the last spoken notify: how often Minesweeper offers routine commentary. */
  spokenGapMs: number;
  /** How long a gated line's wait lasts with no `started` from the show. */
  lineStartMs: number;
  /** How long a line counts as spoken after its first `started`, with no `over`; a `toEnd` line has no such bound. */
  lineSpeakMs: number;
  /** Between face-only reflexes. */
  reflexGapMs: number;
  /** Between `state` context frames. */
  stateGapMs: number;
}

/** How long after a line's TTL the game stops waiting for it to start. */
const LINE_START_MARGIN_MS = 2_000;

export const DEFAULT_OUTBOX_TIMING: OutboxTiming = {
  moveCadenceMs: 1_200,
  cascadePauseMs: 2_000,
  guessHoldMinMs: 2_000,
  guessHoldMaxMs: 3_000,
  pendingMinShowMs: 1_000,
  spokenGapMs: 11_000,
  lineStartMs: 12_000,
  lineSpeakMs: 17_000,
  reflexGapMs: 4_000,
  stateGapMs: 3_000,
};

export interface OutboxOptions {
  /** Receives each serialized frame that passed validation. */
  send: (raw: string) => void;
  now: () => number;
  newId: () => string;
  timing?: Partial<OutboxTiming>;
  /**
   * The show whose line reports the game follows now, or null with no show;
   * read at each spoken send. Compared by identity with a report's sender.
   */
  listener?: () => unknown;
}

export type LineState = "started" | "over";

export interface Outbox {
  readonly timing: OutboxTiming;
  /**
   * Sends the best gated candidate at once, dropping a held one, and returns
   * its id. Else sends the best candidate when the spoken gap allows, or holds
   * it if it beats the held one, and returns null.
   */
  offer(candidates: readonly SalienceCandidate[]): string | null;
  /** A face-only notify: sent when the reflex gap allows, else dropped. */
  reflex(draft: NotifyDraft): void;
  /** The `state` context: latest wins, at most one per state gap. */
  state(text: string): void;
  view(frame: GameViewFrame): void;
  /** The last view frame sent, serialized, or null before the first. */
  lastView(): string | null;
  /** Resolves after `ms`, a negative one counting as 0; rejects with the signal's reason once it aborts. */
  wait(ms: number, signal: AbortSignal): Promise<void>;
  /** A show's report on a followed line; ignored unless `from` is the listener it was sent under. */
  line(id: string, state: LineState, from: unknown): void;
  /** A show's report of its floor: whether any line of it, the game's or not, is in flight or waiting in the Director's queue. Kept until `from` is released. */
  floor(busy: boolean, from: unknown): void;
  /** Ends the owner's waits and forgets its lines and its floor, as when its show stops or its socket closes. */
  release(owner: unknown): void;
  /** Resolves once the listener's last floor report is not busy; at once with no listener. Rejects with the signal's reason once it aborts. */
  free(signal: AbortSignal): Promise<void>;
  /** Resolves once the gated notify's wait ends; at once for null or an id with no wait. */
  settled(id: string | null, signal: AbortSignal): Promise<void>;
  /** Resolves once every line being spoken now, routine or gated, is over. */
  quiet(signal: AbortSignal): Promise<void>;
  /** Resolves once the last end line's wait and every `toEnd` line `reset` kept have ended. */
  ended(signal: AbortSignal): Promise<void>;
  /** Whether the last end line's wait, or a `toEnd` line `reset` kept, is still running. */
  endPending(): boolean;
  /**
   * Drops the held candidate and the coalesced state, ends every other wait
   * and forgets the routine lines. The end line and every `toEnd` line not yet
   * over outlive a board, since the show may still be speaking them, so the
   * next board's opening waits for them; the last-sent times stay.
   */
  reset(): void;
  /** Ends every wait, the end line's and the floor's too, and clears every timer. */
  close(): void;
}

/** A spoken notify the game follows through the show's reports. */
interface Line {
  id: string;
  owner: unknown;
  /** A gated line's wait; a routine line only marks what is being spoken. */
  gated: boolean;
  /** Waited for until its over once started, with no speak bound. */
  toEnd: boolean;
  started: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  waiters: Set<() => void>;
}

export function createOutbox({
  send,
  now,
  newId,
  timing: overrides,
  listener,
}: OutboxOptions): Outbox {
  const timing: OutboxTiming = { ...DEFAULT_OUTBOX_TIMING, ...overrides };
  let lastSpokenAt: number | null = null;
  let lastReflexAt: number | null = null;
  let lastStateAt: number | null = null;
  let held: SalienceCandidate | null = null;
  let heldTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingState: string | null = null;
  let stateTimer: ReturnType<typeof setTimeout> | null = null;
  let lastViewRaw: string | null = null;
  const lines = new Map<string, Line>();
  let endLine: Line | null = null;
  /** The `toEnd` lines a reset kept for the next board's opening. */
  const kept = new Set<Line>();
  /** Each sender's last floor report, kept until that sender is released. */
  const floors = new Map<unknown, boolean>();
  const floorWaiters = new Set<() => void>();

  /** Serializes and validates; returns the frame to send, or null when it was dropped. */
  function validated(frame: object): string | null {
    const raw = JSON.stringify(frame);
    const result = parseGameFrame(raw);
    if (!result.success) {
      // The reason names the failing field only, never the frame's text.
      console.error(`Game outbox dropped an invalid frame: ${result.reason}`);
      return null;
    }
    return raw;
  }

  function emit(frame: object): string | null {
    const raw = validated(frame);
    if (raw !== null) send(raw);
    return raw;
  }

  function finish(line: Line): void {
    if (line.timer !== null) clearTimeout(line.timer);
    line.timer = null;
    lines.delete(line.id);
    kept.delete(line);
    if (endLine === line) endLine = null;
    for (const waiter of line.waiters) waiter();
    line.waiters.clear();
  }

  function follow(
    id: string,
    gate: SalienceCandidate["gate"],
    toEnd: boolean,
    ttlMs: number,
  ): void {
    const owner = listener?.() ?? null;
    if (gate === "end") endLine = null;
    // No show: nothing is followed, so nothing waits.
    if (owner === null) return;
    const line: Line = {
      id,
      owner,
      gated: gate !== undefined,
      toEnd,
      started: false,
      timer: null,
      waiters: new Set(),
    };
    lines.set(id, line);
    if (line.gated) {
      // The game stops waiting only after the line has expired, so a line
      // that outlives `lineStartMs` is still waited for until it does.
      const startMs = Math.max(
        timing.lineStartMs,
        ttlMs + LINE_START_MARGIN_MS,
      );
      line.timer = setTimeout(() => finish(line), startMs);
    }
    if (gate === "end") endLine = line;
  }

  /** Resolves once every line given has finished. */
  function untilFinished(
    watched: readonly Line[],
    signal: AbortSignal,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      let left = watched.length;
      if (left === 0) {
        resolve();
        return;
      }
      const onFinish = () => {
        left -= 1;
        if (left > 0) return;
        signal.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => {
        for (const line of watched) line.waiters.delete(onFinish);
        reject(signal.reason);
      };
      for (const line of watched) line.waiters.add(onFinish);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** Stamps and sends a notify; returns its id, or null when it was dropped. */
  function notify(
    draft: NotifyDraft,
    spoken?: { gate: SalienceCandidate["gate"]; toEnd: boolean },
  ): string | null {
    const message: GameNotifyMessage = {
      ...draft,
      type: "notify",
      id: newId(),
      sentAt: now(),
    };
    const raw = validated(message);
    if (raw === null) return null;
    // Followed before it is sent, so a report the send itself triggers finds it.
    if (spoken) follow(message.id, spoken.gate, spoken.toEnd, message.ttlMs);
    send(raw);
    return message.id;
  }

  function spokenOpensAt(): number {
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

  function sendSpoken(candidate: SalienceCandidate): string | null {
    // A line must not start against the previous move's context.
    if (pendingState !== null) sendStateNow(pendingState);
    // A gated line, of any urgency, counts toward the gap too, so Minesweeper's
    // routine line after it keeps the commentary's pace.
    const id = notify(candidate.draft, {
      gate: candidate.gate,
      toEnd: candidate.toEnd === true,
    });
    if (id !== null) lastSpokenAt = now();
    return id;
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
        sendSpoken(candidate);
      },
      Math.max(0, opensAt - now()),
    );
  }

  // Read at each check, not at the report: the listener changes when the show
  // that owned the waits is released, and the next one is read by its own
  // last report.
  function floorFree(): boolean {
    const owner = listener?.() ?? null;
    return owner === null || floors.get(owner) !== true;
  }

  function wakeIfFree(): void {
    if (!floorFree()) return;
    for (const waiter of [...floorWaiters]) waiter();
  }

  function reset(): void {
    clearHeld();
    if (stateTimer !== null) clearTimeout(stateTimer);
    stateTimer = null;
    pendingState = null;
    for (const line of [...lines.values()]) {
      if (line === endLine) continue;
      if (line.toEnd) kept.add(line);
      else finish(line);
    }
  }

  return {
    timing,

    offer(candidates) {
      let gated: SalienceCandidate | null = null;
      for (const candidate of candidates) {
        if (candidate.gate === undefined) continue;
        if (gated === null || candidate.score > gated.score) gated = candidate;
      }
      if (gated !== null) {
        // Never held, so no wait includes gap time; a held line is old news.
        clearHeld();
        return sendSpoken(gated);
      }
      let best: SalienceCandidate | null = held;
      for (const candidate of candidates) {
        if (best === null || candidate.score > best.score) best = candidate;
      }
      if (best === null || best === held) return null;
      const opensAt = spokenOpensAt();
      if (now() >= opensAt) {
        // Only the best is kept: a lower held one is old news by now.
        clearHeld();
        sendSpoken(best);
      } else {
        hold(best, opensAt);
      }
      return null;
    },

    reflex(draft) {
      const at = now();
      if (lastReflexAt !== null && at - lastReflexAt < timing.reflexGapMs) {
        return;
      }
      if (notify(draft) !== null) lastReflexAt = at;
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

    view(frame) {
      const raw = emit(frame);
      if (raw !== null) lastViewRaw = raw;
    },

    lastView() {
      return lastViewRaw;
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
        const timer = setTimeout(
          () => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          },
          Math.max(0, ms),
        );
        signal.addEventListener("abort", onAbort, { once: true });
      });
    },

    line(id, state, from) {
      const line = lines.get(id);
      if (line === undefined || line.owner !== from) return;
      if (state === "over") {
        finish(line);
        return;
      }
      // Taken once: a second start never extends the bound.
      if (line.started) return;
      line.started = true;
      if (line.timer !== null) clearTimeout(line.timer);
      line.timer = null;
      if (!line.toEnd) {
        line.timer = setTimeout(() => finish(line), timing.lineSpeakMs);
      }
    },

    floor(busy, from) {
      floors.set(from, busy);
      wakeIfFree();
    },

    release(owner) {
      for (const line of [...lines.values()]) {
        if (line.owner === owner) finish(line);
      }
      floors.delete(owner);
      wakeIfFree();
    },

    free(signal) {
      return new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        if (floorFree()) {
          resolve();
          return;
        }
        const onFree = () => {
          floorWaiters.delete(onFree);
          signal.removeEventListener("abort", onAbort);
          resolve();
        };
        const onAbort = () => {
          floorWaiters.delete(onFree);
          reject(signal.reason);
        };
        floorWaiters.add(onFree);
        signal.addEventListener("abort", onAbort, { once: true });
      });
    },

    settled(id, signal) {
      const line = id === null ? undefined : lines.get(id);
      return untilFinished(line?.gated ? [line] : [], signal);
    },

    quiet(signal) {
      // Only what is being spoken now: a line that starts later is older news
      // that the caller's next line overtakes.
      const speaking = [...lines.values()].filter((line) => line.started);
      return untilFinished(speaking, signal);
    },

    ended(signal) {
      const pending = [...kept];
      if (endLine !== null) pending.push(endLine);
      return untilFinished(pending, signal);
    },

    endPending() {
      return endLine !== null || kept.size > 0;
    },

    reset,

    close() {
      reset();
      if (endLine !== null) finish(endLine);
      for (const line of [...kept]) finish(line);
      floors.clear();
      wakeIfFree();
    },
  };
}
