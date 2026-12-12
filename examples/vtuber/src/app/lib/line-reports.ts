import type {
  DirectorLogEntry,
  DirectorSnapshot,
  ShowEvent,
} from "../../director";

export interface LineReportsOptions {
  /** A game line started, or is over however it ended. */
  line(id: string, state: "started" | "over"): void;
  /** The show started running, or stopped running. */
  show(running: boolean): void;
  /**
   * A line of any source is in flight or waiting in the Director's queue, or
   * neither any more; reported on change while the show runs. A stopped show
   * frees the floor game-side.
   */
  floor?(busy: boolean): void;
}

/**
 * Follows each game notify through the Director by the event object the game
 * source emits for it: the Director logs that same object with its decision,
 * and the line it creates from there on by line id. Listens through
 * `onDirector`, which takes a Director listener's arguments.
 */
export function createLineReports({ line, show, floor }: LineReportsOptions) {
  // Events emitted but not yet decided on, to the notify id.
  const pending = new Map<ShowEvent, string>();
  // Accepted lines not yet over, by line id, to the notify id.
  const lines = new Map<string, string>();
  let running = false;
  let busy = false;

  function follow(entry: DirectorLogEntry): void {
    switch (entry.kind) {
      case "decision": {
        const id = pending.get(entry.event);
        if (id === undefined) return;
        pending.delete(entry.event);
        if (entry.decision.kind === "ignore") line(id, "over");
        else lines.set(entry.decision.line.id, id);
        return;
      }
      case "line-start": {
        const id = lines.get(entry.line.id);
        if (id !== undefined) line(id, "started");
        return;
      }
      case "line-end":
      case "line-dropped": {
        const id = lines.get(entry.line.id);
        if (id === undefined) return;
        lines.delete(entry.line.id);
        line(id, "over");
      }
    }
  }

  return {
    /** Call before the event is emitted: the Director decides on it at once. */
    track(id: string, event: ShowEvent): void {
      pending.set(event, id);
    },
    onDirector(
      snapshot: DirectorSnapshot,
      entries: readonly DirectorLogEntry[],
    ): void {
      if (snapshot.status !== "running") {
        // Leaving running ends every wait at once, so what the stopped show
        // still logs (a cut line settling) has no one to tell. Line ids start
        // over in the next show, so nothing of this one may carry into it.
        if (running) {
          running = false;
          pending.clear();
          lines.clear();
          busy = false;
          show(false);
        }
        return;
      }
      if (!running) {
        running = true;
        show(true);
      }
      for (const entry of entries) follow(entry);
      // A queued line counts: a viewer's message waits out the line interval
      // with nothing in flight, and a game line sent then would be answered
      // after it, or go stale behind it.
      const taken = snapshot.inFlight !== null || snapshot.queue.length > 0;
      if (taken !== busy) {
        busy = taken;
        floor?.(busy);
      }
    },
  };
}

export type LineReports = ReturnType<typeof createLineReports>;
