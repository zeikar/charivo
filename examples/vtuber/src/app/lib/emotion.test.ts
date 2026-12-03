import { createCharivo, type LLMMessage, type TTSManager } from "@charivo/core";
import { createCascadeBrain, createLLMManager } from "@charivo/llm";
import { describe, expect, it, vi } from "vitest";
import { HARU_CHARACTER, HARU_EXPRESSION_DESCRIPTIONS } from "./character";
import { createEmotionMemory, EMOTION_PROMPT, readEmotion } from "./emotion";
import { createReplyReview } from "./reply-review";

const LABELS = ["warm", "excited", "sad", "surprised", "deadpan"];

describe("readEmotion", () => {
  it.each([
    "[sad] Oh no.",
    "[ sad ]  Oh no.",
    " [Sad]Oh no.",
    "[sad]: Oh no.",
    "**[sad]** Oh no.",
    "[sad][excited] Oh no.",
    "[sad] Oh [warm] no.",
  ])("takes the tag off %j", (reply) => {
    expect(readEmotion(reply)).toEqual({
      text: "Oh no.",
      name: "sad",
      emotion: {
        affect: { expression: "F04" },
        instructions: expect.stringContaining("sad"),
      },
    });
  });

  it.each([
    "[focused] I flag B2.",
    "[constructor] I flag B2.",
    "[sad/deadpan] I flag B2.",
    "[emotion: sad] I flag B2.",
  ])("drops an unknown tag from %j and knows no emotion", (reply) => {
    expect(readEmotion(reply)).toEqual({ text: "I flag B2." });
  });

  it.each(["No tag here.", "[B2] is safe!", "It said [wow].", "[".repeat(30)])(
    "leaves %j as it is",
    (reply) => {
      expect(readEmotion(reply)).toEqual({ text: reply });
    },
  );

  it("keeps emphasis that opens the line", () => {
    expect(readEmotion("[warm] *waves* hi").text).toBe("*waves* hi");
  });

  it("knows every label the prompt offers, with a face Haru has", () => {
    for (const label of LABELS) {
      expect(EMOTION_PROMPT).toContain(`[${label}]`);
      const { emotion } = readEmotion(`[${label}] Hi.`);
      expect(HARU_EXPRESSION_DESCRIPTIONS).toHaveProperty(
        emotion!.affect.expression as string,
      );
    }
  });
});

/** Haru on a scripted model, with what it was sent and how she spoke. */
function show(replies: string[]) {
  const requests: LLMMessage[][] = [];
  const speak = vi.fn<TTSManager["speak"]>(async () => {});
  const emotions = createEmotionMemory();
  const brain = createCascadeBrain(
    createLLMManager(
      emotions.tagging({
        async call(messages) {
          requests.push(messages);
          return replies[requests.length - 1]!;
        },
      }),
    ),
    { review: createReplyReview(emotions) },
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
  const shown: unknown[] = [];
  charivo.on("avatar:expression", ({ expressionId }) =>
    shown.push(expressionId),
  );
  charivo.on("performance:start", ({ affectResolved }) =>
    shown.push(affectResolved),
  );
  const say = (text: string) => brain.submit({ kind: "user", text }).done;
  return { brain, requests, speak, shown, say };
}

describe("Haru's emotion", () => {
  it("shows and says the tagged line, without its tag", async () => {
    const { brain, speak, shown, say } = show(["[sad] Oh no."]);
    const result = await say("hi");

    expect(result).toMatchObject({ status: "completed", text: "Oh no." });
    expect(speak).toHaveBeenCalledWith(
      "Oh no.",
      expect.objectContaining({
        instructions: "Soft, slow and sad, close to tears.",
      }),
    );
    expect(shown).toEqual([true, "F04"]);
    expect(brain.getHistory().at(-1)!.content).toBe("Oh no.");
  });

  it.each(["[warm] Hi.", "Hi.", "[focused] Hi."])(
    "says %j in her own style",
    async (reply) => {
      const { speak, say } = show([reply]);
      await say("hi");
      expect(speak).toHaveBeenCalledWith(
        "Hi.",
        expect.objectContaining({
          instructions: HARU_CHARACTER.voice!.instructions,
        }),
      );
    },
  );

  it("leaves the face of an untagged line to the avatar director", async () => {
    const { shown, say } = show(["Hi."]);
    await say("hi");
    expect(shown).toEqual([false]);
  });

  it("asks for a tag last, after the prompt's rule against tags", async () => {
    const { requests, say } = show(["[warm] Hi."]);
    await say("hi");
    const [system, ...rest] = requests[0]!;
    expect(system!.content).toContain("no bracketed emotion tags");
    expect(system!.content.endsWith(EMOTION_PROMPT)).toBe(true);
    expect(JSON.stringify(rest)).not.toContain(EMOTION_PROMPT);
  });

  it("speaks and keeps nothing of a reply that is only a tag", async () => {
    const { brain, speak, say } = show(["[warm]"]);
    expect(await say("hi")).toMatchObject({
      status: "failed",
      stage: "generate",
    });
    expect(speak).not.toHaveBeenCalled();
    expect(
      brain.getHistory().filter(({ type }) => type === "character"),
    ).toEqual([]);
  });

  it("sends the model its own lines with their tags, an untagged one as warm", async () => {
    const { requests, say } = show(["[sad] Oh no.", "Hi.", "[warm] Bye."]);
    await say("one");
    await say("two");
    await say("three");

    expect(
      requests[2]!
        .filter(({ role }) => role !== "system")
        .map(({ role, content }) => `${role}: ${content}`),
    ).toEqual([
      "user: one",
      "assistant: [sad] Oh no.",
      "user: two",
      "assistant: [warm] Hi.",
      "user: three",
    ]);
  });
});
