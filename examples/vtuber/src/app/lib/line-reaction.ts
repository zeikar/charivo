import type { AvatarClassifier } from "@charivo/avatar";
import type { AffectMap, AvatarControlCatalog } from "@charivo/core";
import type { CascadeReply } from "@charivo/llm";

/** How a line is shown and said. */
export type LineReaction = Pick<CascadeReply, "affect" | "instructions">;

/**
 * The line waits for its reaction, so a slow one is given up. 22 of 23 took 1.2
 * to 2.0 s in shows on gpt-5.6-terra (2026-12-03).
 */
const REACTION_TIMEOUT_MS = 2_500;

// The voice that goes with a face, by the model's expression ids. A face not
// listed keeps Haru's own style. Picked by ear from samples of the local voice
// (2026-12-03), which follows some styles only: asked to sound surprised it was
// not clearly so, and asked to whisper it did not.
const VOICE_STYLES: Record<string, string> = {
  laugh: "Very excited and loud, laughing, fast.",
  sad: "Soft, slow and sad, close to tears.",
};

/**
 * Asks `classifier` how a line is shown and said. Never rejects: a failure or a
 * timeout is reported to `onError`, and the line goes out in Haru's own style.
 */
export function createLineReaction(
  classifier: AvatarClassifier,
  catalog: AvatarControlCatalog,
  onError: (error: unknown) => void,
): (text: string) => Promise<LineReaction> {
  return async (text) => {
    try {
      const { expressionId, motion } = await classifier({
        text,
        catalog,
        signal: AbortSignal.timeout(REACTION_TIMEOUT_MS),
      });
      const instructions =
        expressionId !== undefined && Object.hasOwn(VOICE_STYLES, expressionId)
          ? VOICE_STYLES[expressionId]
          : undefined;
      return { affect: { expression: expressionId, motion }, instructions };
    } catch (error) {
      onError(error);
      return {};
    }
  };
}

/** The game's own word for how a moment feels, sent with its event. */
export interface AffectHint {
  affect: string;
  intensity: number;
}

/**
 * The reaction for a line about a game event: the face the game asked for,
 * through the affect map, and the voice that goes with that face. No request,
 * so the line does not wait, and the face cannot contradict the reflex. No
 * motion: an entry's motion plays once, with the reflex. Null
 * for a hint the map does not show, which leaves the line to the classifier.
 */
export function reactionForHint(
  { affect, intensity }: AffectHint,
  map: AffectMap,
): LineReaction | null {
  const listed = Object.hasOwn(map, affect) ? map[affect] : [];
  // As the body resolves it: the entry with the highest minimum not above the
  // intensity.
  let expressionId: string | undefined;
  let best = -Infinity;
  for (const entry of Array.isArray(listed) ? listed : [listed]) {
    const min = entry.minIntensity ?? 0;
    if (min <= intensity && min > best) {
      best = min;
      expressionId = entry.expressionId;
    }
  }
  if (expressionId === undefined) return null;
  // The face by id, not the label: the label would resolve the map's motion
  // again, and the reflex already played it at the event.
  return {
    affect: { expression: expressionId },
    instructions: Object.hasOwn(VOICE_STYLES, expressionId)
      ? VOICE_STYLES[expressionId]
      : undefined,
  };
}
