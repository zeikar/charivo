import {
  createCharivo,
  type LLMClient,
  type LLMMessage,
  type Message,
} from "@charivo/core";
import { createCascadeBrain, createLLMManager } from "@charivo/llm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createReplyReview,
  SPOKEN_REPLY_MAX_CHARS,
  STAGE_DIRECTION_REPLY_MESSAGE,
} from "./reply-review";
import type { LineReaction } from "./line-reaction";

const react = vi.fn<(text: string) => Promise<LineReaction>>(async () => ({}));
const reviewReply = createReplyReview(react);

beforeEach(() => react.mockClear());

function direction(content: string): Message {
  return {
    id: `d-${content.length}`,
    content,
    timestamp: new Date(0),
    type: "direction",
  };
}

const input: Message = {
  id: "u-1",
  content: "Hi!",
  timestamp: new Date(0),
  type: "user",
};

async function review(text: string, directions: Message[]) {
  return reviewReply({ input, reply: { text }, directions });
}

describe("reviewReply", () => {
  const cue =
    "The stream is ending. Thank the viewers for hanging out and say a warm goodbye.";

  it.each([
    cue,
    `  ${cue.toUpperCase()}  `,
    `Okay: "thank the viewers for   hanging out" and so on`,
  ])("withholds a reply that repeats a direction: %s", async (reply) => {
    await expect(review(reply, [direction(cue)])).rejects.toThrow(
      STAGE_DIRECTION_REPLY_MESSAGE,
    );
  });

  it("withholds a repeated short direction only when it appears whole", async () => {
    const short = [direction("Say hi.")];
    await expect(review("Well, say hi!", short)).rejects.toThrow(
      STAGE_DIRECTION_REPLY_MESSAGE,
    );
    expect(await review("Hi, say it again", short)).toEqual({
      text: "Hi, say it again",
    });
  });

  it("passes an ordinary reply that shares a few words with a direction", async () => {
    const reply = "Thank you all for hanging out, it was a warm stream. Bye!";
    expect(await review(reply, [direction(cue)])).toEqual({ text: reply });
  });

  it("passes every reply when there are no directions", async () => {
    expect(await review(cue, [])).toEqual({ text: cue });
  });

  it("passes the reply on as given, affect included", async () => {
    const reply = { text: "Hello!", affect: { expression: "smile" } };
    expect(await reviewReply({ input, reply, directions: [] })).toEqual(reply);
  });
});

describe("the reply's reaction", () => {
  it("goes out with the reply", async () => {
    const reaction = { affect: { expression: "sad" }, instructions: "Sad." };
    react.mockResolvedValueOnce(reaction);
    expect(await review("Oh no.", [])).toEqual({ text: "Oh no.", ...reaction });
    expect(react).toHaveBeenCalledWith("Oh no.");
  });

  it("is not asked for when the reply is withheld", async () => {
    await expect(review("Say hi.", [direction("Say hi.")])).rejects.toThrow();
    expect(react).not.toHaveBeenCalled();
  });
});

describe("the spoken length", () => {
  const long =
    "That was a really close call and my heart is still racing from it. " +
    "I honestly thought the next card would be a low one for sure. " +
    "Anyway, let us keep going and see what the deck has in store for us.";

  it("cuts a long reply on a sentence end within the cap", async () => {
    expect(long.length).toBeGreaterThan(SPOKEN_REPLY_MAX_CHARS);
    const { text } = await review(long, []);
    expect(text.length).toBeLessThanOrEqual(SPOKEN_REPLY_MAX_CHARS);
    expect(text).toMatch(/[.!?]$/);
    expect(long.startsWith(text)).toBe(true);
  });

  it("cuts on a short first sentence when no later one ends within the cap", async () => {
    const burst =
      "Oh no, a bust! I really thought that next card was going to come up " +
      "low because the last three were all high in a row and I was honestly " +
      "feeling really lucky about it";
    expect(burst.length).toBeGreaterThan(SPOKEN_REPLY_MAX_CHARS);
    expect(await review(burst, [])).toEqual({ text: "Oh no, a bust!" });
  });

  it("asks for the reaction of the cut text", async () => {
    const { text } = await review(long, []);
    expect(react).toHaveBeenCalledWith(text);
    expect(react).not.toHaveBeenCalledWith(long);
  });

  it("returns a reply at the cap as it is", async () => {
    const exact = "a".repeat(SPOKEN_REPLY_MAX_CHARS);
    expect(await review(exact, [])).toEqual({ text: exact });
  });

  it("still withholds a reply that repeats a cue only past the cap", async () => {
    const cue = "Thank the viewers for hanging out and say a warm goodbye.";
    const reply = `${"Well, ".repeat(30)}${cue}`;
    expect(reply.indexOf("Thank")).toBeGreaterThan(SPOKEN_REPLY_MAX_CHARS);
    await expect(review(reply, [direction(cue)])).rejects.toThrow(
      STAGE_DIRECTION_REPLY_MESSAGE,
    );
  });
});

describe("reviewReply on a cascade brain", () => {
  it("passes a reply reusing the words of a user or event entry", async () => {
    const words = "A dragon appeared near the castle gate";
    const requests: LLMMessage[][] = [];
    const client: LLMClient = {
      async call(messages) {
        requests.push(messages);
        return `${words}, wow!`;
      },
    };
    const brain = createCascadeBrain(
      createLLMManager(client, { directionRole: "user" }),
      { review: reviewReply },
    );
    createCharivo({
      brain,
      character: { id: "haru", name: "Haru" },
    });

    const results = [];
    for (const input of [
      { kind: "user", speaker: "rin", text: words },
      { kind: "event", source: "game", text: words, respond: "must" },
      { kind: "direction", text: "Keep the energy up." },
    ] as const) {
      results.push(await brain.submit(input).done);
    }

    expect(results.map((result) => result.status)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
    // The last request carried both entries, then the direction.
    const reply = `${words}, wow!`;
    expect(requests.at(-1)?.slice(1)).toEqual([
      { role: "user", content: `rin: ${words}` },
      { role: "assistant", content: reply },
      { role: "user", content: `<event source="game">${words}</event>` },
      { role: "assistant", content: reply },
      {
        role: "user",
        content: expect.stringMatching(
          /^\[Stage direction .*\] Keep the energy up\.$/,
        ),
      },
    ]);
  });
});
