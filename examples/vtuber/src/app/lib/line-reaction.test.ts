import { readFileSync } from "node:fs";
import type { AvatarClassifier } from "@charivo/avatar";
import { createCharivo, type TTSManager } from "@charivo/core";
import { createCascadeBrain, createLLMManager } from "@charivo/llm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HARU_AFFECT_MAP, HARU_CHARACTER, HARU_MODEL_PATH } from "./character";
import { createLineReaction, reactionForHint } from "./line-reaction";
import { createReplyReview } from "./reply-review";

// The model the show loads, read from the file, so an Iki refresh that renames
// a face fails here instead of leaving the show without it.
const MODEL = JSON.parse(
  readFileSync(
    new URL(`../../../public${HARU_MODEL_PATH}`, import.meta.url),
    "utf8",
  ),
) as { expressions: { id: string }[]; motions: Record<string, unknown[]> };
const CATALOG = {
  expressions: MODEL.expressions.map(({ id }) => id),
  motions: Object.fromEntries(
    Object.entries(MODEL.motions).map(([group, clips]) => [
      group,
      clips.length,
    ]),
  ),
};
const VOICED = [
  ["laugh", /excited/],
  ["sad", /sad/],
] as const;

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
    const motion = { group: "Shake", index: 0 };
    const { react } = setup(async () => ({ expressionId: "sad", motion }));
    expect(await react("Oh no.")).toEqual({
      affect: { expression: "sad", motion },
      instructions: expect.stringContaining("sad"),
    });
  });

  it.each(VOICED)(
    "has the voice match the face %s",
    async (expressionId, style) => {
      const { react } = setup(async () => ({ expressionId }));
      expect((await react("Hi.")).instructions).toMatch(style);
    },
  );

  it.each(["smile", "angry", "surprised", "shy", "constructor", undefined])(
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
    ["sad", 0.9, "sad", /sad/],
    ["happy", 0.5, "smile", undefined],
    ["happy", 0.9, "laugh", /excited/],
    ["surprised", 0.9, "surprised", undefined],
    ["nervous", 0.5, "nervous", undefined],
    ["relieved", 0.5, "relieved", undefined],
  ] as const)(
    "shows %s at %d as %s, by id so the reflex's motion is not played again, and says it in its face's style",
    (affect, intensity, face, style) => {
      const reaction = reactionForHint({ affect, intensity }, HARU_AFFECT_MAP)!;
      expect(reaction.affect).toEqual({ expression: face });
      if (style) expect(reaction.instructions).toMatch(style);
      else expect(reaction.instructions).toBeUndefined();
    },
  );
});

it("names only faces the model has", () => {
  const named = [
    ...Object.values(HARU_AFFECT_MAP).flatMap((faces) =>
      (Array.isArray(faces) ? faces : [faces]).map((f) => f.expressionId),
    ),
    ...VOICED.map(([id]) => id),
  ];
  expect(CATALOG.expressions).toEqual(expect.arrayContaining(named));
});

it("names only motions the model has", () => {
  const groups = Object.values(HARU_AFFECT_MAP).flatMap((faces) =>
    (Array.isArray(faces) ? faces : [faces]).flatMap((f) =>
      f.motion ? [f.motion.group] : [],
    ),
  );
  expect(groups.length).toBeGreaterThan(0);
  expect(Object.keys(CATALOG.motions)).toEqual(expect.arrayContaining(groups));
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
    const { brain, log } = show(async () => ({ expressionId: "sad" }));
    await brain.submit({ kind: "user", text: "hi" }).done;
    expect(log).toEqual([
      "face sad",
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
          finish = () => resolve({ expressionId: "sad" });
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
