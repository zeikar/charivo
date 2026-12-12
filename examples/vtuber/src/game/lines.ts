// The neutral shape of a spoken line, shared by every game: the draft the
// outbox stamps and sends, the candidate a game ranks, and the helpers that
// build them. Imports only the wire protocol.

import { GAME_MAX_TEXT_LENGTH } from "./protocol.ts";
import type { GameNotifyMessage } from "./protocol.ts";

/**
 * Above the Director's line interval and failure backoff, so admission never
 * refuses a spoken result. A result can still go stale in the queue behind a
 * long line it may not cut, such as an answer to a viewer.
 */
export const SPOKEN_TTL_MS = 20_000;
/**
 * The TTL of a line the game waits for, whatever its urgency. Below the 12 s
 * the game waits for the show to start it, so a waited line starts while the
 * game still waits for it or never.
 */
export const GATED_TTL_MS = 10_000;
/**
 * The TTL of a line the game waits for until it is over. Above the Director's
 * 14 s failure backoff, which admission counts from the failed line's start,
 * or a line sent just after a failed one is refused as expired; and above the
 * wait behind a viewer's reply it may not cut. The outbox waits TTL plus its
 * margin for such a line to start.
 */
export const WAITED_TTL_MS = 18_000;

/** A notify before the outbox gives it an `id` and `sentAt`. */
export type NotifyDraft = Omit<GameNotifyMessage, "type" | "id" | "sentAt">;

export interface SalienceCandidate {
  score: number;
  /**
   * Set on a line the game waits for: before its next move, or after a
   * board's end. Such a line need not be `high`; it starts while the game
   * still waits for it or never.
   */
  gate?: "move" | "end";
  /**
   * Once the show reports the line started, the game waits until it reports
   * it over: a slow but healthy line has no speak bound to outlast.
   */
  toEnd?: boolean;
  draft: NotifyDraft;
}

const codePoints = (text: string) => [...text].length;

// An over-long text is rejected on the wire, not truncated, so a text over
// the cap is recomposed without its reason clause rather than lost.
export function guarded(compose: (withReason: boolean) => string): string {
  const full = compose(true);
  return codePoints(full) <= GAME_MAX_TEXT_LENGTH ? full : compose(false);
}

export function spoken(
  score: number,
  urgency: NotifyDraft["urgency"],
  text: string,
  affectHint?: string,
): SalienceCandidate {
  const draft: NotifyDraft = { urgency, ttlMs: SPOKEN_TTL_MS, text };
  if (affectHint !== undefined) draft.affectHint = affectHint;
  return { score, draft };
}

/**
 * A line the game waits for: `high`, so it cuts idle filler, and expired
 * before the game stops waiting for the show to start it.
 */
export function gated(
  candidate: SalienceCandidate,
  gate: "move" | "end",
): SalienceCandidate {
  return {
    ...candidate,
    gate,
    draft: { ...candidate.draft, urgency: "high", ttlMs: GATED_TTL_MS },
  };
}

/**
 * A line the game waits for until it is over, keeping its urgency, and expires
 * before the game stops waiting for the show to start it (the outbox waits
 * its TTL plus a margin). Only High-Low sends
 * one, and only with no line in flight or queued, so its urgency decides only
 * against a line that arrives after it.
 */
export function waited(
  candidate: SalienceCandidate,
  gate: "move" | "end" = "move",
): SalienceCandidate {
  return {
    ...candidate,
    gate,
    toEnd: true,
    draft: { ...candidate.draft, ttlMs: WAITED_TTL_MS },
  };
}
