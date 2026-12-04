import type { AvatarClassifier } from "@charivo/avatar";
import { createCharivo, type TTSManager } from "@charivo/core";
import { createCascadeBrain, createLLMManager } from "@charivo/llm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HARU_CHARACTER, HARU_EXPRESSION_DESCRIPTIONS } from "./character";
import { HARU_AFFECT_MAP } from "./character";
import { createLineReaction, reactionForHint } from "./line-reaction";
import { createReplyReview } from "./reply-review";

const CATALOG = {
  expressions: Object.keys(HARU_EXPRESSION_DESCRIPTIONS),
  motions: { TapBody: 4 },
};

function setup(classifier: AvatarClassifier) {
  const classify = vi.fn(classifier);
  const onError = vi.fn();
  return {
    classify,
    onError,
    react: createLineReaction(classify, CATALOG, onError),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createLineReaction", () => {
  it("classifies the line against the catalog", async () => {
    const { classify, react } = setup(async () => ({}));
    await react("Oh no.");
    expect(classify).toHaveBeenCalledWith({
      text: "Oh no.",
      catalog: CATALOG,
      signal: expect.any(AbortSignal),
    });
  });

  it("answers the face, the motion and the voice style that goes with the face", async () => {
    const motion = { group: "TapBody", index: 1 };
    const { react } = setup(async () => ({ expressionId: "F04", motion }));
    expect(await react("Oh no.")).toEqual({
      affect: { expression: "F04", motion },
      instructions: expect.stringContaining("sad"),
    });
  });

  it.each([
    ["F02", /excited/],
    ["F04", /sad/],
    ["F05", /excited/],
    ["F08", /deadpan/],
  ])("has the voice match the face %s", async (expressionId, style) => {
    const { react } = setup(async () => ({ expressionId }));
    expect((await react("Hi.")).instructions).toMatch(style);
  });

  it.each(["F01", "F03", "F06", "F07", "constructor", undefined])(
    "keeps Haru's own style with the face %s",
    async (expressionId) => {
      const { react } = setup(async () => ({ expressionId }));
      expect((await react("Hi.")).instructions).toBeUndefined();
    },
  );

  it("reports a failure and answers no reaction", async () => {
    const error = new Error("no JSON");
    const { onError, react } = setup(async () => {
      throw error;
    });
    expect(await react("Hi.")).toEqual({});
    expect(onError).toHaveBeenCalledWith(error);
  });

  it("gives up a classification that takes longer than 2.5 s", async () => {
    const deadline = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(deadline.signal);
    const { onError, react } = setup(
      ({ signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    const reaction = react("Hi.");
    expect(timeout).toHaveBeenCalledWith(2_500);
    deadline.abort();
    expect(await reaction).toEqual({});
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

describe("reactionForHint", () => {
  it.each([
    ["sad", 0.9, /sad/],
    ["happy", 0.5, undefined],
    ["happy", 0.9, /excited/],
    ["surprised", 0.9, undefined],
  ] as const)(
    "shows %s at %d and says it in its face's style",
    (affect, intensity, style) => {
      const reaction = reactionForHint({ affect, intensity }, HARU_AFFECT_MAP)!;
      expect(reaction.affect).toEqual({ expression: { affect, intensity } });
      if (style) expect(reaction.instructions).toMatch(style);
      else expect(reaction.instructions).toBeUndefined();
    },
  );
});

it("leaves a hint the map does not show to the classifier", () => {
  expect(
    reactionForHint({ affect: "bored", intensity: 0.5 }, HARU_AFFECT_MAP),
  ).toBeNull();
});

/** Haru on a brain whose replies are classified by `classifier`. */
function show(classifier: AvatarClassifier) {
  const log: string[] = [];
  const speak = vi.fn<TTSManager["speak"]>(async (text, options) => {
    log.push(`speak ${text} {${options?.instructions}}`);
  });
  const brain = createCascadeBrain(
    createLLMManager({ call: async () => "Oh no." }),
    { review: createReplyReview(setup(classifier).react) },
  );
  const charivo = createCharivo({
    brain,
    tts: {
      speak,
      stop: async () => {},
      setVoice() {},
      isSupported: () => true,
    },
    character: HARU_CHARACTER,
  });
  charivo.on("avatar:expression", ({ expressionId }) => {
    log.push(`face ${expressionId}`);
  });
  return { brain, log };
}

describe("a line on the cascade brain", () => {
  it("shows its face and is said in its style", async () => {
    const { brain, log } = show(async () => ({ expressionId: "F04" }));
    await brain.submit({ kind: "user", text: "hi" }).done;
    expect(log).toEqual([
      "face F04",
      "speak Oh no. {Soft, slow and sad, close to tears.}",
    ]);
  });

  it("is said in Haru's own style when the classification fails", async () => {
    const { brain, log } = show(async () => {
      throw new Error("down");
    });
    await brain.submit({ kind: "user", text: "hi" }).done;
    expect(log).toEqual([
      `speak Oh no. {${HARU_CHARACTER.voice!.instructions}}`,
    ]);
  });

  it("is not said once interrupted during its classification", async () => {
    let finish!: () => void;
    const { brain, log } = show(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ expressionId: "F04" });
        }),
    );
    const turn = brain.submit({ kind: "user", text: "hi" });
    await vi.waitFor(() => expect(finish).toBeDefined());
    await brain.interrupt();
    finish();
    expect((await turn.done).status).toBe("cancelled");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).toEqual([]);
  });
});
