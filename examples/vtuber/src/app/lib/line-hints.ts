import type { LineInput } from "../../director";
import { agentEventInput } from "../../director/line-input";
import type { AffectHint } from "./line-reaction";

/** Old enough that its line was dropped or ignored long ago. */
const MAX_REMEMBERED = 20;

/**
 * Carries a game event's affect hint to the line spoken about it. The game
 * source remembers it by the event's text, which a line about the event takes
 * as its input; the port looks it up as the line starts.
 */
export function createLineHints() {
  const hints = new Map<string, AffectHint>();
  let current: AffectHint | undefined;

  return {
    remember(text: string, hint: AffectHint): void {
      // As the line will carry it, cleaned up the same way.
      const key = agentEventInput("", text).text;
      hints.delete(key);
      hints.set(key, hint);
      if (hints.size > MAX_REMEMBERED) {
        hints.delete(hints.keys().next().value!);
      }
    },
    /** The line now starting; its event's hint, if any, becomes current. */
    start(input: LineInput): void {
      current = input.kind === "event" ? hints.get(input.text) : undefined;
      if (input.kind === "event") hints.delete(input.text);
    },
    /** The hint of the line started last, if it had one. */
    current(): AffectHint | undefined {
      return current;
    },
  };
}

export type LineHints = ReturnType<typeof createLineHints>;
