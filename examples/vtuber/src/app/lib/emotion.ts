import type { AffectCue, LLMClient } from "@charivo/core";

/** How Haru shows and says a line in one emotion. */
interface Emotion {
  affect: AffectCue;
  /** Absent: her own style, `voice.instructions`. */
  instructions?: string;
}

// Faces and motions by the meanings in character.ts. The styles were picked by
// ear from samples of the local voice (2026-12-03), which follows some only:
// asked to sound surprised it was not clearly so, and asked to whisper it did
// not, so a surprised line is left to its words.
const EMOTIONS = {
  warm: { affect: { expression: "F01" } },
  excited: {
    affect: { expression: "F02", motion: { group: "TapBody", index: 1 } },
    instructions: "Very excited and loud, laughing, fast.",
  },
  sad: {
    affect: { expression: "F04" },
    instructions: "Soft, slow and sad, close to tears.",
  },
  surprised: {
    affect: { expression: "F06", motion: { group: "TapBody", index: 2 } },
  },
  deadpan: {
    affect: { expression: "F08" },
    instructions: "Flat, deadpan, unimpressed.",
  },
} satisfies Record<string, Emotion>;

const DEFAULT_EMOTION = "warm";

/**
 * Goes last in the system message. Charivo's own prompt asks for plain text
 * "with no bracketed emotion tags", which this has to overrule.
 */
export const EMOTION_PROMPT = `One exception to plain text: start every reply with one emotion tag in square brackets that fits how the line is said: ${Object.keys(
  EMOTIONS,
)
  .map((name) => `[${name}]`)
  .join(
    ", ",
  )}. Write exactly one tag, first, then the spoken line. The tag sets your voice and face and is never heard.`;

// A short bracket without digits opening a reply is a tag even if unknown or spaced
// ("[focused]", "[ warm ]", both measured); a cell ("[B2]") is not.
const OPENING_TAG = /^[\s*]*\[\s*([^\][\p{N}]{1,24}?)\s*\][*:]*\s*/u;
const KNOWN_TAG = new RegExp(
  `\\[\\s*(?:${Object.keys(EMOTIONS).join("|")})\\s*\\]\\s*`,
  "gi",
);

/** A reply without its tags, and how to show and say it if the first is known. */
export function readEmotion(reply: string): {
  text: string;
  name?: string;
  emotion?: Emotion;
} {
  const tag = OPENING_TAG.exec(reply);
  const name = tag?.[1]!.toLowerCase();
  const text = reply
    .slice(tag?.[0].length ?? 0)
    .replace(KNOWN_TAG, "")
    .trim();
  return name !== undefined && Object.hasOwn(EMOTIONS, name)
    ? { text, name, emotion: EMOTIONS[name as keyof typeof EMOTIONS] }
    : { text };
}

/**
 * Keeps the model writing tags. History holds the lines as spoken, without
 * them, and a model that sees none in its own lines stops writing them; the
 * README has the measurements.
 */
export function createEmotionMemory() {
  const names = new Map<string, string>();

  return {
    /** Records the emotion a line was spoken in. */
    remember(text: string, name: string = DEFAULT_EMOTION): void {
      names.set(text, name);
    },
    /** `client`, asked for tags and sent the remembered lines with theirs on. */
    tagging(client: LLMClient): LLMClient {
      return {
        call: (messages, options) =>
          client.call(
            messages.map((message, index) => {
              // The manager puts the character's prompt first.
              if (index === 0 && message.role === "system") {
                return {
                  ...message,
                  content: `${message.content}\n${EMOTION_PROMPT}`,
                };
              }
              const name =
                message.role === "assistant"
                  ? names.get(message.content)
                  : undefined;
              return name === undefined
                ? message
                : { ...message, content: `[${name}] ${message.content}` };
            }),
            options,
          ),
      };
    },
  };
}

export type EmotionMemory = ReturnType<typeof createEmotionMemory>;
