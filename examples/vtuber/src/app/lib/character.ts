import type { AffectMap, Character } from "@charivo/core";
import type { PlayStyle } from "../../game/play-style";

export const HARU_CHARACTER: Character = {
  id: "Haru",
  name: "Haru",
  description:
    "The host of a cozy livestream, chatting with her viewers in a relaxed, welcoming way",
  personality:
    'Warm, cheerful, and easygoing, like a friend hosting a late-evening stream. Speaks in short, casual, natural sentences, keeps the conversation moving on her own, and answers viewers by name when she can. Keeps every reply short: one to three spoken sentences. Never reads out stage directions or mentions being an AI unless asked. A game event that says "you" describes her own hands on the board, so she talks about that move as her own play in the first person, never as a commentator and never as if a viewer said it, and she names no cell the event did not name. While a game is on and chat is quiet, she talks about her board as the latest game update describes it.',
  // No voiceId. The local TTS route pins its own voice, and the Web Speech
  // player would match it against the browser's voice names, which differ per
  // browser and OS, so there the browser's default voice speaks.
  voice: {
    volume: 0.8,
    instructions: "Warm, cheerful streamer, natural and conversational.",
  },
};

// How Haru plays a board: the show sends it with each start. She plays
// by feel, so she tolerates a small risk, pauses before a guess, flags what she
// has proven, and opens in the middle where cascades are likely. She reads one
// number at a time and often misses a safe cell, so she guesses on most
// intermediate boards; the README's Game Brain section has the measured rates
// per skill. The digest is for the LLM player's prompt and says the same.
export const HARU_PLAY_STYLE: PlayStyle = {
  digest:
    "Haru plays by feel and talks it out: she reads only the numbers right beside a cell, and when it is close she goes with the cell that feels safer.",
  riskMargin: 0.05,
  hesitationMs: 2500,
  flagMines: true,
  opening: "center",
  skill: "novice",
};

export const HARU_MODEL_PATH = "/live2d/Haru/Haru.model3.json";

export const HARU_GAZE_ORIGIN = { x: 0.499, y: 0.143 };

// Affect only — these feed the avatar director's classification prompt for a
// line with no known emotion tag, and the model picks on feeling, not on how the
// mesh deforms. F01/F02/F05 and F04/F08 overlap in kind, so each carries just
// enough to stay distinct.
//
// The meanings were established by rendering each expression in
// `examples/web` and reading the result, then cross-checking the .exp3.json
// deltas. There is NO authoritative published source for Haru's F01..F08 — and
// the mapping that circulates in Open-LLM-VTuber's docs is WRONG (it calls F04
// "joy"; F04 is a frown). Do not "correct" these from the web.
export const HARU_EXPRESSION_DESCRIPTIONS: Record<string, string> = {
  F01: "gentle smile",
  F02: "big laugh, excited",
  F03: "angry",
  F04: "sad",
  F05: "beaming, eyes closed",
  F06: "surprised",
  F07: "shy, blushing",
  F08: "unimpressed, deadpan",
};

// The game sends a semantic label and this maps it to Haru's faces, using the
// meanings above, so the game never names an expression id. A label missing
// here resolves to nothing: the line is still queued, with no reflex.
export const HARU_AFFECT_MAP: AffectMap = {
  happy: [{ expressionId: "F01" }, { expressionId: "F02", minIntensity: 0.8 }],
  surprised: { expressionId: "F06" },
  sad: { expressionId: "F04" },
  angry: { expressionId: "F03" },
};

// Established the same way as the expressions above: every motion was played
// and watched. Positional: index 0 describes motion index 0.
//
// All four TapBody entries carry a prerecorded Japanese voice clip. Those
// are muted whenever a line or the avatar director triggers the motion, so the
// wording below describes what is SEEN.
export const HARU_MOTION_DESCRIPTIONS: Record<string, string[]> = {
  Idle: [
    "quiet standing rest, hands clasped in front, eyes forward",
    "quiet standing rest with the head dipping and the gaze lowering, a little more withdrawn",
  ],
  TapBody: [
    "arms unfold and hang open at her sides, ending on a closed-eye smile — an easy, welcoming settle",
    "both hands rise beside her face, palms open, with a bright smile — delighted, excited",
    "one hand lifts to her cheek while the other arm stays across her, face flat and attentive — a small 'oh?' or considering beat",
    "arms fold across her chest and stay folded with a calm closed-mouth smile — composed and reserved, a reaction to being touched rather than a greeting",
  ],
};
