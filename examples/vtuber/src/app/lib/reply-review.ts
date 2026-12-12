import type { CascadeReply, CascadeReviewInput } from "@charivo/llm";
import { boundReply, SENTENCE_END } from "../api/reply-budget";
import type { LineReaction } from "./line-reaction";

export const STAGE_DIRECTION_REPLY_MESSAGE =
  "Reply withheld: it repeated a stage direction";

// Applied here, not in the chat route: the route also carries the avatar
// classifier's JSON reply, which a cap this low could cut open, so the route
// and its 1,190-character history budget stay as they are. A long reply ends
// on its last sentence end within 160 characters, however early that falls,
// since the persona's quick bursts often open with a few words; only a reply
// with none there is cut on a word.
export const SPOKEN_REPLY_MAX_CHARS = 160;

// A cue shorter than this must appear whole; a longer one is matched by any
// run of this many characters, so a partial quote is caught too.
const CUE_MATCH_CHARS = 30;

function cutSpoken(text: string): string {
  if (text.length <= SPOKEN_REPLY_MAX_CHARS) return text;
  let end = 0;
  for (const match of text.matchAll(SENTENCE_END)) {
    const at = match.index + match[0].length;
    if (at > SPOKEN_REPLY_MAX_CHARS) break;
    end = at;
  }
  return end > 0
    ? text.slice(0, end)
    : boundReply(text, SPOKEN_REPLY_MAX_CHARS);
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function repeatsCue(reply: string, cues: string[]): boolean {
  const text = normalize(reply);
  return cues.some((cue) => {
    if (cue.length <= CUE_MATCH_CHARS) return text.includes(cue);
    for (let i = 0; i + CUE_MATCH_CHARS <= cue.length; i++) {
      if (text.includes(cue.slice(i, i + CUE_MATCH_CHARS))) return true;
    }
    return false;
  });
}

/**
 * The cascade brain's `review`: a reply repeating a stage direction of its
 * request verbatim throws, so the line fails and nothing is spoken. A
 * paraphrase still gets through. The brain hands over `direction` entries
 * only, so a reply reacting to a viewer or an event can reuse their words.
 *
 * Any other reply is cut to `SPOKEN_REPLY_MAX_CHARS` on a sentence end, after
 * the cue check so a cue repeated past the cut is still caught, and goes out
 * with what `react` answers for the cut text, so its face is there before its
 * voice, which has the style to match.
 */
export function createReplyReview(
  react: (text: string) => Promise<LineReaction>,
) {
  return async ({
    reply,
    directions,
  }: CascadeReviewInput): Promise<CascadeReply> => {
    const cues = directions
      .map((direction) => normalize(direction.content))
      .filter((cue) => cue !== "");
    if (repeatsCue(reply.text, cues)) {
      throw new Error(STAGE_DIRECTION_REPLY_MESSAGE);
    }
    const text = cutSpoken(reply.text);
    return { ...reply, text, ...(await react(text)) };
  };
}
