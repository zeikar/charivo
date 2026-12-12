// Turns the game's messages into what the show does with them. A
// `notify` becomes a reflex on the face at once, then an agent event the
// Director paces like any other; a `context` becomes silent history that
// replaces the game's previous state; the feed going offline replaces that
// state with a note, so later lines are not prompted with a stale level.

import type {
  CharacterBody,
  ConversationBrain,
  BrainTurnResult,
} from "@charivo/core";
import type {
  AgentEvent,
  ExternalShowEvent,
  ShowEventSource,
} from "../director";
import type {
  GameMessage,
  GameNotifyMessage,
  GameUrgency,
} from "../game/protocol";

export type GameFeedEvent =
  | { kind: "message"; message: GameMessage }
  | { kind: "offline" };

export interface GameFeed {
  /** Returns the unsubscribe. */
  subscribe(listener: (event: GameFeedEvent) => void): () => void;
}

export type GameSourceReport =
  | {
      kind: "reflex";
      id: string;
      affect: string;
      /** What the affect map resolved; null when the label maps to nothing. */
      expressionId: string | null;
      holdMs: number;
    }
  | { kind: "expired"; id: string; lateByMs: number }
  | { kind: "offline-note" }
  | { kind: "error"; message: string };

export interface CharivoGameSourceOptions {
  feed: GameFeed;
  brain: Pick<ConversationBrain, "submit">;
  body: Pick<CharacterBody, "react">;
  report(entry: GameSourceReport): void;
  /** Hears the affect hint of each event it emits, with the event's text. */
  onHint?(text: string, hint: { affect: string; intensity: number }): void;
  /**
   * Hears each event it emits, just before the emit, with the notify's id.
   * The Director logs this same object, so the line can be followed by it.
   */
  onEvent?(id: string, event: AgentEvent): void;
}

const GAME_EVENT_SOURCE = "game";
const STATE_HISTORY_KEY = "game:state";
// Long enough to read on her face over the line she is speaking: a live show
// at 1,500 ms let the reflex fade almost before the face had turned.
const REFLEX_HOLD_MS = 4_000;
const URGENCY_INTENSITY: Record<GameUrgency, number> = {
  low: 0.3,
  normal: 0.5,
  high: 0.9,
};

export const GAME_OFFLINE_NOTE =
  "The game feed is offline, so the game's current state is unknown.";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type SlotWrite = "state" | "note";

interface Run {
  emit(event: ExternalShowEvent): void;
  unsubscribe(): void;
}

export function createCharivoGameSource({
  feed,
  brain,
  body,
  report,
  onHint,
  onEvent,
}: CharivoGameSourceOptions): ShowEventSource<ExternalShowEvent> {
  // The started run; a feed event or a settled write from any other run is
  // ignored, so nothing reacts, emits or reports after stop().
  let current: Run | null = null;
  // What the newest accepted write puts in the history slot. The brain
  // writes queued inputs in submit order, so this is what the slot holds once
  // the pending writes land. An offline note is written only over a state.
  let slot: SlotWrite | null = null;

  function write(kind: SlotWrite, text: string, run: Run): void {
    let turn;
    try {
      turn = brain.submit({
        kind: "event",
        source: GAME_EVENT_SOURCE,
        text,
        respond: "silent",
        history: { replaceKey: STATE_HISTORY_KEY },
      });
    } catch (error) {
      // Refused outright: the slot keeps what it had.
      report({ kind: "error", message: errorMessage(error) });
      return;
    }
    slot = kind;
    void turn.done.then((result: BrainTurnResult) => {
      if (current !== run) return;
      if (result.status === "failed") {
        // A failed note left the state in place, so the next offline retries.
        // A failed context is left as "state": at worst one unneeded note.
        if (kind === "note") slot = "state";
        report({ kind: "error", message: result.error.message });
        return;
      }
      if (kind === "note") report({ kind: "offline-note" });
    });
  }

  function handleNotify(message: GameNotifyMessage, run: Run): void {
    const now = Date.now();
    // A sentAt in the future cannot buy the message more than its TTL.
    const expiresAt = Math.min(message.sentAt, now) + message.ttlMs;
    const left = expiresAt - now;
    if (left <= 0) {
      report({ kind: "expired", id: message.id, lateByMs: now - expiresAt });
      return;
    }

    // No hint means the game asked for no face: no react() and no report. A
    // hint the affect map lacks is still tried and reported with a null
    // expressionId, so the panel shows which labels need mapping.
    if (message.affectHint !== undefined) {
      const holdMs = Math.min(REFLEX_HOLD_MS, left);
      const { resolved } = body.react({
        expression: {
          affect: message.affectHint,
          intensity: URGENCY_INTENSITY[message.urgency],
        },
        source: GAME_EVENT_SOURCE,
        hold: { ms: holdMs },
        priority: "reflex",
      });
      report({
        kind: "reflex",
        id: message.id,
        affect: message.affectHint,
        expressionId: resolved.expressionId ?? null,
        holdMs,
      });
    }

    // The game asked for the face only; no event, so the Director's pacing
    // cannot turn it into a line.
    if (message.speak === false) return;

    if (message.affectHint !== undefined) {
      onHint?.(message.text, {
        affect: message.affectHint,
        intensity: URGENCY_INTENSITY[message.urgency],
      });
    }
    const event: AgentEvent = {
      kind: "agent",
      source: GAME_EVENT_SOURCE,
      text: message.text,
      priority: message.urgency,
      expiresAt,
    };
    // Before the emit, which the Director decides on synchronously.
    onEvent?.(message.id, event);
    run.emit(event);
  }

  function handle(event: GameFeedEvent, run: Run): void {
    if (event.kind === "offline") {
      if (slot === "state") write("note", GAME_OFFLINE_NOTE, run);
      return;
    }
    const { message } = event;
    if (message.type === "notify") {
      handleNotify(message, run);
    } else {
      write("state", message.text, run);
    }
  }

  return {
    start(emit) {
      // A second start() keeps the first run rather than subscribing twice.
      if (current) return;
      slot = null;
      const run: Run = { emit, unsubscribe: () => {} };
      current = run;
      run.unsubscribe = feed.subscribe((event) => {
        if (current === run) handle(event, run);
      });
    },
    stop() {
      current?.unsubscribe();
      current = null;
    },
  };
}
