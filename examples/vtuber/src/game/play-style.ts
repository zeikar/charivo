// How the persona plays: the show sends this with each board and the game
// process keeps no copy. This module imports nothing so the browser bundle and
// the Node process can both load it as is.

export const PLAY_STYLE_MAX_DIGEST = 200;
export const PLAY_STYLE_MAX_RISK_MARGIN = 0.15;
export const PLAY_STYLE_MIN_HESITATION_MS = 2_000;
export const PLAY_STYLE_MAX_HESITATION_MS = 3_000;

/** How far the player can deduce; a lower skill guesses where an expert would not. */
export const PLAY_SKILLS = ["novice", "casual", "expert"] as const;
export type PlaySkill = (typeof PLAY_SKILLS)[number];

export interface PlayStyle {
  /** A short text for the LLM player: who is playing and how. */
  digest: string;
  /** How much worse than the best guess a candidate may be and still count as tied. */
  riskMargin: number;
  /** The hold before a guess is revealed. */
  hesitationMs: number;
  /** Whether proven mines are flagged. */
  flagMines: boolean;
  opening: "corner" | "center";
  skill: PlaySkill;
}

export type PlayStyleResult =
  | { success: true; style: PlayStyle }
  | { success: false; reason: string };

/** Validates a play style, copying only the known fields. */
export function parsePlayStyle(value: unknown): PlayStyleResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { success: false, reason: "play style is not an object" };
  }
  const raw = value as Record<string, unknown>;
  if (typeof raw.digest !== "string") {
    return { success: false, reason: "play style digest must be a string" };
  }
  if ([...raw.digest].length > PLAY_STYLE_MAX_DIGEST) {
    return {
      success: false,
      reason: `play style digest is over ${PLAY_STYLE_MAX_DIGEST} characters`,
    };
  }
  if (
    typeof raw.riskMargin !== "number" ||
    !(raw.riskMargin >= 0 && raw.riskMargin <= PLAY_STYLE_MAX_RISK_MARGIN)
  ) {
    return {
      success: false,
      reason: `play style riskMargin must be 0 to ${PLAY_STYLE_MAX_RISK_MARGIN}`,
    };
  }
  if (
    typeof raw.hesitationMs !== "number" ||
    !Number.isInteger(raw.hesitationMs) ||
    raw.hesitationMs < PLAY_STYLE_MIN_HESITATION_MS ||
    raw.hesitationMs > PLAY_STYLE_MAX_HESITATION_MS
  ) {
    return {
      success: false,
      reason: `play style hesitationMs must be an integer ${PLAY_STYLE_MIN_HESITATION_MS} to ${PLAY_STYLE_MAX_HESITATION_MS}`,
    };
  }
  if (typeof raw.flagMines !== "boolean") {
    return { success: false, reason: "play style flagMines must be a boolean" };
  }
  if (raw.opening !== "corner" && raw.opening !== "center") {
    return {
      success: false,
      reason: 'play style opening must be "corner" or "center"',
    };
  }
  const skill = PLAY_SKILLS.find((s) => s === raw.skill);
  if (skill === undefined) {
    return {
      success: false,
      reason: `play style skill must be one of ${PLAY_SKILLS.join(", ")}`,
    };
  }
  return {
    success: true,
    style: {
      digest: raw.digest,
      riskMargin: raw.riskMargin,
      hesitationMs: raw.hesitationMs,
      flagMines: raw.flagMines,
      opening: raw.opening,
      skill,
    },
  };
}
