import {
  toCharivoError,
  type AffectCue,
  type EventMap,
  type LLMManager,
  type Message,
} from "@charivo/core";

/** A reply as `review` sees it and returns it. */
export interface CascadeReply {
  text: string;
  /** Shown when the reply is performed. */
  affect?: AffectCue;
  /** How it is spoken; see `PerformRequest.instructions`. */
  instructions?: string;
}

/** What `review` is handed for one reply. */
export interface CascadeReviewInput {
  /** A copy of what the reply answers; its `id` is the turn's (`BrainTurn.id`). */
  input: Message;
  reply: CascadeReply;
  /**
   * Copies of the `direction` entries of the request the reply came from:
   * those in history when it was built, plus `input` when that is a direction
   * only the request showed (an ephemeral one, or any a preparation answers).
   */
  directions: Message[];
}

export type CascadeReview = (
  input: CascadeReviewInput,
) => CascadeReply | null | Promise<CascadeReply | null>;

/** One request for a reply, and the reviewed reply it will give. */
export interface ReplyRequest {
  /** The history it was built from; empty when that could not be read. */
  history: Message[];
  /** Set once `reply` has settled. */
  settled: boolean;
  /** Aborts it, unless it has settled. */
  abort(): void;
  /**
   * `null` when review withheld the reply or the request was aborted before
   * review; rejects when the request or review failed.
   */
  reply: Promise<CascadeReply | null>;
}

/**
 * Asks `llm` for the reply to `message` and passes it through `review`. The
 * request is made before this returns. With `ephemeral`, `message` is shown to
 * the model beside the history rather than being in it. Writes no history.
 */
export function requestReply(
  llm: LLMManager,
  review: CascadeReview | undefined,
  message: Message,
  ephemeral: boolean,
): ReplyRequest {
  const abortController = new AbortController();
  let history: Message[] = [];
  const reply = (async () => {
    history = [...llm.getHistory()];
    const shown = ephemeral ? [...history, message] : history;
    return generate(
      llm,
      review,
      message,
      ephemeral,
      shown.filter(({ type }) => type === "direction"),
      abortController.signal,
    );
  })();
  const request: ReplyRequest = {
    history,
    settled: false,
    abort: () => {
      if (!request.settled) {
        abortController.abort();
      }
    },
    reply,
  };
  // Also handles the failure of a reply that no turn takes.
  const settle = () => {
    request.settled = true;
  };
  reply.then(settle, settle);
  return request;
}

async function generate(
  llm: LLMManager,
  review: CascadeReview | undefined,
  message: Message,
  ephemeral: boolean,
  directions: Message[],
  signal: AbortSignal,
): Promise<CascadeReply | null> {
  // The last tool-chosen expression is held back and shown with the reply, so
  // a reply that is withheld or superseded shows no face.
  let affect: AffectCue | undefined;
  let text: string;
  try {
    text = await llm.generateResponse(message, {
      callerOwnsHistory: true,
      ephemeral,
      isCancelled: () => signal.aborted,
      signal,
      interceptProjection: (event, payload) => {
        if (event !== "avatar:expression") {
          return false;
        }
        const { expressionId } = payload as EventMap["avatar:expression"];
        affect = { expression: expressionId };
        return true;
      },
    });
  } catch (error) {
    throw toCharivoError(
      "provider",
      error,
      "Failed to generate a character response",
    );
  }

  const reply: CascadeReply = { text, ...(affect ? { affect } : {}) };
  if (!review) {
    return reply;
  }
  if (signal.aborted) {
    return null;
  }
  try {
    const answer: unknown = await review({
      input: { ...message },
      reply,
      directions: directions.map((direction) => ({ ...direction })),
    });
    if (answer !== null && !isCascadeReply(answer)) {
      throw new TypeError(
        "review must return null or a reply with a string text",
      );
    }
    return (
      answer && {
        text: answer.text,
        affect: answer.affect ?? affect,
        instructions: answer.instructions,
      }
    );
  } catch (error) {
    throw toCharivoError("provider", error, "The reply review failed");
  }
}

/** What `review` hands back, checked since a JS caller can return anything. */
function isCascadeReply(value: unknown): value is CascadeReply {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { text?: unknown }).text === "string"
  );
}
