// How the persona plays High-Low: the show sends this with each deck and the
// game process keeps no copy. This module imports nothing so the browser
// bundle and the Node process can both load it as is.

export const HIGH_LOW_STYLE_MAX_DIGEST = 200;
export const HIGH_LOW_STYLE_MIN_HESITATION_MS = 2_000;
export const HIGH_LOW_STYLE_MAX_HESITATION_MS = 3_000;
export const HIGH_LOW_STYLE_MAX_CLOSE_MARGIN = 0.3;
/** `HILO_BASE_POINTS`, copied so this module imports nothing: every run starts there. */
export const HIGH_LOW_STYLE_MIN_BIG_POT = 100;
/** What a style that omits `talkEvery` gets, so a request written before it still starts. */
export const HIGH_LOW_STYLE_DEFAULT_TALK_EVERY = 3;

export interface HighLowStyle {
  /** A short text for the LLM player: who is playing and how. */
  digest: string;
  /** The hold before a decisive call's card turns, or a cash-out shows. */
  hesitationMs: number;
  /** How far apart the two calls' chances may be, pushes aside, and still be a close call. */
  closeMargin: number;
  /** The run's points from which an unsure call puts a big pot at stake. */
  bigPot: number;
  /**
   * How often a routine card gets a line: only the `talkEvery`-th routine card
   * (a routine call that comes up right or pushes) since the deck's last line
   * of any kind is spoken about; 1 is a line on every card. The deck's first
   * line, a decisive call's announcement and result, a cash-out, every bust
   * and the deck's end are always spoken. An integer of at least 1.
   */
  talkEvery: number;
}

export type HighLowStyleResult =
  | { success: true; style: HighLowStyle }
  | { success: false; reason: string };

/** Validates a High-Low style, copying only the known fields. */
export function parseHighLowStyle(value: unknown): HighLowStyleResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { success: false, reason: "high-low style is not an object" };
  }
  const raw = value as Record<string, unknown>;
  if (typeof raw.digest !== "string") {
    return { success: false, reason: "high-low style digest must be a string" };
  }
  if ([...raw.digest].length > HIGH_LOW_STYLE_MAX_DIGEST) {
    return {
      success: false,
      reason: `high-low style digest is over ${HIGH_LOW_STYLE_MAX_DIGEST} characters`,
    };
  }
  if (
    typeof raw.hesitationMs !== "number" ||
    !Number.isInteger(raw.hesitationMs) ||
    raw.hesitationMs < HIGH_LOW_STYLE_MIN_HESITATION_MS ||
    raw.hesitationMs > HIGH_LOW_STYLE_MAX_HESITATION_MS
  ) {
    return {
      success: false,
      reason: `high-low style hesitationMs must be an integer ${HIGH_LOW_STYLE_MIN_HESITATION_MS} to ${HIGH_LOW_STYLE_MAX_HESITATION_MS}`,
    };
  }
  if (
    typeof raw.closeMargin !== "number" ||
    !(
      raw.closeMargin >= 0 && raw.closeMargin <= HIGH_LOW_STYLE_MAX_CLOSE_MARGIN
    )
  ) {
    return {
      success: false,
      reason: `high-low style closeMargin must be 0 to ${HIGH_LOW_STYLE_MAX_CLOSE_MARGIN}`,
    };
  }
  if (
    typeof raw.bigPot !== "number" ||
    !Number.isInteger(raw.bigPot) ||
    raw.bigPot < HIGH_LOW_STYLE_MIN_BIG_POT
  ) {
    return {
      success: false,
      reason: `high-low style bigPot must be an integer of at least ${HIGH_LOW_STYLE_MIN_BIG_POT}`,
    };
  }
  // Only an omitted field gets the default; a null one is present and refused.
  const talkEvery =
    raw.talkEvery === undefined
      ? HIGH_LOW_STYLE_DEFAULT_TALK_EVERY
      : raw.talkEvery;
  if (
    typeof talkEvery !== "number" ||
    !Number.isInteger(talkEvery) ||
    talkEvery < 1
  ) {
    return {
      success: false,
      reason: "high-low style talkEvery must be an integer of at least 1",
    };
  }
  return {
    success: true,
    style: {
      digest: raw.digest,
      hesitationMs: raw.hesitationMs,
      closeMargin: raw.closeMargin,
      bigPot: raw.bigPot,
      talkEvery,
    },
  };
}
