import type { AvatarClassifier } from "@charivo/avatar";
import type { AvatarControlCatalog } from "@charivo/core";
import type { CascadeReply } from "@charivo/llm";

/** How a line is shown and said. */
export type LineReaction = Pick<CascadeReply, "affect" | "instructions">;

/**
 * The line waits for its reaction, so a slow one is given up. 22 of 23 took 1.2
 * to 2.0 s in shows on gpt-5.6-terra (2026-12-03).
 */
const REACTION_TIMEOUT_MS = 2_500;

// The voice that goes with a face, by the meanings in character.ts. A face not
// listed keeps Haru's own style. Picked by ear from samples of the local voice
// (2026-12-03), which follows some styles only: asked to sound surprised it was
// not clearly so, and asked to whisper it did not.
const EXCITED = "Very excited and loud, laughing, fast.";
const VOICE_STYLES: Record<string, string> = {
  F02: EXCITED,
  F04: "Soft, slow and sad, close to tears.",
  F05: EXCITED,
  F08: "Flat, deadpan, unimpressed.",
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
