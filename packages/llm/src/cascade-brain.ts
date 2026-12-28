import {
  CharivoStateError,
  toCharivoError,
  type BrainHistoryPolicy,
  type BrainInput,
  type BrainPreparation,
  type BrainTurn,
  type BrainTurnResult,
  type Character,
  type CharacterBody,
  type CharivoError,
  type ConversationBrain,
  type HistoryRollback,
  type LLMManager,
  type Message,
  type PerformanceHandle,
  type PerformanceResult,
} from "@charivo/core";
import { resolveBrainInput } from "./brain-input";
import {
  requestReply,
  type CascadeReply,
  type CascadeReview,
  type ReplyRequest,
} from "./cascade-reply";

export interface CascadeBrainOptions {
  /**
   * Runs between the reply and its presentation. The reply it returns is the
   * one presented; `null` ends the turn `silent` with nothing presented; a
   * throw ends it `failed` at `generate`.
   */
  review?: CascadeReview;
}

/** One submitted input that responds. */
interface CascadeTurn {
  /** The body it was submitted on, which hears all its events. */
  body: CharacterBody;
  message: Message;
  history: BrainHistoryPolicy;
  request?: ReplyRequest;
  /** Undoes the input's own write, for a failed generation. */
  inputRollback?: HistoryRollback;
  /** The reviewed reply, once there is one. */
  text: string;
  performance?: PerformanceHandle;
  /** Undoes the reply's write; set once the reply is in history. */
  replyRollback?: HistoryRollback;
  settle(result: BrainTurnResult): void;
}

/** An input being prepared. */
interface Preparation {
  message: Message;
  history: BrainHistoryPolicy;
  /** Made as soon as it can be, and again once outdated (`nextRequest`). */
  request?: ReplyRequest;
}

/**
 * Listeners, abort listeners, the LLM client and TTS can all call back into
 * the brain synchronously. So a call has two parts:
 *
 * - What it decides, at once: which turn is `live`, which preparations are
 *   still open, which body is attached, whether an `auto` input responds.
 * - What follows from that (events, history, requests, the performance), in an
 *   operation. One runs at a time, in call order (`run`), so a call made from
 *   a callback waits for the operation that raised it, and no operation is
 *   entered halfway.
 *
 * Whatever takes a turn out of `live` ends that turn, so each ends once.
 */
class CascadeBrain implements Required<ConversationBrain> {
  private body: CharacterBody | null = null;
  /** The latest turn, until it ends or is cancelled. */
  private live?: CascadeTurn;
  /** Neither submitted nor discarded. */
  private readonly preparations = new Set<Preparation>();
  private readonly waiting: Array<() => void> = [];
  private running = false;

  constructor(
    private readonly llm: LLMManager,
    private readonly review: CascadeReview | undefined,
  ) {
    // One emitter for the manager's lifetime, forwarding to whichever body is
    // attached when an event is raised: tool events never reach a detached
    // body, and are dropped while none is attached.
    llm.setEventEmitter?.({
      emit: (event, data) => {
        this.body?.emit(event, data);
      },
    });
  }

  setBody(body: CharacterBody | null): void {
    if (body) {
      this.body = body;
    } else {
      logFailedStop(this.detach());
    }
  }

  setCharacter(character: Character): void {
    const open = this.closePreparations();
    this.run(() => {
      abort(open);
      this.llm.setCharacter(character);
    });
  }

  clearHistory(): void {
    this.run(() => this.llm.clearHistory());
  }

  getHistory(): Message[] {
    return this.llm.getHistory();
  }

  submit(input: BrainInput): BrainTurn {
    const body = this.requireBody("submit");
    const { message, respond, history } = resolveBrainInput(input);
    // A turn whose performance has ended is no longer under way, though it
    // stays live for a microtask more.
    const responds =
      respond === "must" ||
      (respond === "auto" &&
        (!this.live || this.live.performance?.result !== undefined) &&
        body.getFloor().state === "idle");
    if (responds) {
      return this.startTurn(body, message, history);
    }

    const { done, settle } = createOutcome();
    this.run(() => {
      body.emit("message:sent", { message });
      try {
        this.write(message, history);
        settle({ status: "silent" });
      } catch (error) {
        settle(failed("generate", "", toCharivoError("state", error)));
      }
    });
    return { id: message.id, done, cancel: () => Promise.resolve() };
  }

  prepare(input: BrainInput): BrainPreparation {
    this.requireBody("prepare");
    const { message, respond, history } = resolveBrainInput(input);
    if (respond !== "must") {
      throw new CharivoStateError(
        `prepare() needs an input that responds "must", not "${respond}"`,
      );
    }

    const preparation: Preparation = { message, history };
    this.preparations.add(preparation);
    // Its request is made as soon as nothing is running and it can be.
    this.run(() => undefined);
    return {
      id: message.id,
      submit: () => {
        if (!this.preparations.delete(preparation)) {
          throw new CharivoStateError(
            "This preparation was already submitted or discarded",
          );
        }
        return this.startTurn(
          this.requireBody("submit"),
          message,
          history,
          preparation,
        );
      },
      discard: () => {
        if (this.preparations.delete(preparation)) {
          this.run(() => abort([preparation]));
        }
      },
    };
  }

  interrupt(): Promise<void> {
    return this.cancel(this.live);
  }

  async dispose(): Promise<void> {
    const stopped = this.detach();
    try {
      this.clearHistory();
    } finally {
      await stopped;
    }
  }

  /**
   * Runs `operation` once those before it are done: at once, unless called
   * from a callback of one that is running. When none is left, the requests
   * preparations need are made, so nothing has to remember to.
   */
  private run(operation: () => void): void {
    if (this.running) {
      this.waiting.push(operation);
      return;
    }
    this.running = true;
    try {
      operation();
    } finally {
      for (
        let next = this.waiting.shift() ?? this.nextRequest();
        next;
        next = this.waiting.shift() ?? this.nextRequest()
      ) {
        try {
          next();
        } catch (error) {
          // Its caller has returned already.
          console.error("A call queued on the cascade brain failed:", error);
        }
      }
      this.running = false;
    }
  }

  /**
   * Makes the request of a preparation that can be prepared and has none, or
   * whose reply came but no longer answers history. While any request under way
   * is outdated, none is made again: a review that writes history on every run
   * outdates its own request, so it would otherwise have them made without end.
   */
  private nextRequest(): (() => void) | undefined {
    // The live turn may still commit its reply, or is about to be ended and
    // may take it out again.
    const { live } = this;
    if (live && (!live.replyRollback || live.performance?.result)) {
      return undefined;
    }
    for (const preparation of this.preparations) {
      const { message, history, request } = preparation;
      // The request for a keyed input would show it beside the entry it is to
      // replace.
      if (
        typeof history === "string" &&
        this.hasNoTools() &&
        (!request ||
          (request.settled &&
            !this.isCurrent(request) &&
            !this.awaitsOutdated()))
      ) {
        return () => {
          preparation.request = requestReply(
            this.llm,
            this.review,
            message,
            true,
          );
        };
      }
    }
    return undefined;
  }

  /** Whether a preparation's request under way no longer answers history. */
  private awaitsOutdated(): boolean {
    return [...this.preparations].some(
      ({ request }) => request && !request.settled && !this.isCurrent(request),
    );
  }

  private requireBody(method: string): CharacterBody {
    if (!this.body) {
      throw new CharivoStateError(
        `${method}() was called with no body attached; attach the brain first`,
      );
    }
    return this.body;
  }

  /** Takes out every preparation, so none can be submitted any more. */
  private closePreparations(): Preparation[] {
    const open = [...this.preparations];
    this.preparations.clear();
    return open;
  }

  /**
   * Retires the live turn and discards what is prepared. The body goes first,
   * so no listener of either can submit or prepare again.
   */
  private detach(): Promise<void> {
    this.body = null;
    const open = this.closePreparations();
    const stopped = this.interrupt();
    this.run(() => abort(open));
    return stopped;
  }

  /** Retires `turn`, if it is live, with no successor. */
  private cancel(turn: CascadeTurn | undefined): Promise<void> {
    if (!turn || this.live !== turn) {
      return Promise.resolve();
    }
    this.live = undefined;
    return new Promise((resolve) => {
      this.run(() => resolve(this.retire(turn)));
    });
  }

  private startTurn(
    body: CharacterBody,
    message: Message,
    history: BrainHistoryPolicy,
    preparation?: Preparation,
  ): BrainTurn {
    const { done, settle } = createOutcome();
    const turn: CascadeTurn = { body, message, history, text: "", settle };
    const previous = this.live;
    this.live = turn;
    this.run(() => this.begin(turn, previous, preparation));
    return { id: message.id, done, cancel: () => this.cancel(turn) };
  }

  private begin(
    turn: CascadeTurn,
    previous: CascadeTurn | undefined,
    preparation: Preparation | undefined,
  ): void {
    const { message, history } = turn;
    turn.body.emit("message:sent", { message });
    if (previous) {
      logFailedStop(this.retire(previous));
    }

    if (preparation?.request) {
      // Only the input's own write may come after what a held reply has seen.
      if (this.isCurrent(preparation.request)) {
        turn.request = preparation.request;
      } else {
        abort([preparation]);
      }
    }
    try {
      turn.inputRollback = this.write(message, history);
    } catch (error) {
      this.fail(turn, "generate", toCharivoError("state", error));
      return;
    }
    if (this.live !== turn) {
      // Superseded or cancelled from a callback above: spare the request.
      return;
    }
    turn.request ??= requestReply(
      this.llm,
      this.review,
      message,
      history === "ephemeral",
    );
    turn.request.reply
      .then((reply) => this.run(() => this.present(turn, reply)))
      .catch((error: unknown) =>
        this.run(() => {
          if (this.live === turn) {
            undo(turn.inputRollback);
            this.fail(turn, "generate", toCharivoError("provider", error));
          }
        }),
      );
  }

  /** Whether a held reply answers history as it stands, and no tool was missed. */
  private isCurrent({ history }: ReplyRequest): boolean {
    try {
      const current = this.llm.getHistory();
      return (
        current.length === history.length &&
        current.every((message, index) => message === history[index]) &&
        this.hasNoTools()
      );
    } catch {
      // Not lost: the request made instead reads it again and reports it.
      return false;
    }
  }

  /**
   * A tool would act before its turn, so a held reply needs there to be none.
   * A manager that cannot list its tools may have some.
   */
  private hasNoTools(): boolean {
    try {
      return this.llm.getRegisteredTools?.().length === 0;
    } catch {
      // Not lost: an ordinary turn lists the tools again and reports it.
      return false;
    }
  }

  /** Writes an input by its history policy. */
  private write(
    message: Message,
    history: BrainHistoryPolicy,
  ): HistoryRollback | undefined {
    if (history === "ephemeral") {
      return undefined;
    }
    return history === "keep"
      ? this.llm.addToHistory(message)
      : this.llm.addToHistory(message, { replaceKey: history.replaceKey });
  }

  private present(turn: CascadeTurn, reply: CascadeReply | null): void {
    if (this.live !== turn) {
      return;
    }
    if (!reply) {
      // Withheld: the input stays in history.
      this.end(turn, { status: "silent" });
      return;
    }
    const { text, affect, instructions } = reply;
    turn.text = text;
    const message: Message = {
      id: `${turn.message.id}-reply`,
      content: text,
      timestamp: new Date(),
      characterId: this.llm.getCharacter()?.id,
      type: "character",
    };
    turn.body.emit("message:received", { message });
    if (this.live !== turn) {
      return;
    }

    let performance: PerformanceHandle;
    try {
      performance = turn.body.perform({
        text,
        origin: "cascade",
        affect,
        instructions,
      });
    } catch (error) {
      this.fail(turn, "tts", toCharivoError("state", error));
      return;
    }
    turn.performance = performance;
    // The body calls speak() a microtask after `started`, so the reply is in
    // history only once it has rendered and always before it is heard.
    void performance.started.then((started) => {
      if (started) {
        this.run(() => this.commit(turn, performance, message));
      }
    });
    void performance.done.then((result) =>
      this.run(() => this.end(turn, outcome(text, result))),
    );
  }

  private commit(
    turn: CascadeTurn,
    performance: PerformanceHandle,
    reply: Message,
  ): void {
    if (this.live !== turn) {
      return;
    }
    try {
      // A reply to an ephemeral input has no stored prompt to lose.
      turn.replyRollback =
        turn.history === "ephemeral"
          ? this.llm.addToHistory(reply, { standalone: true })
          : this.llm.addToHistory(reply);
    } catch (error) {
      this.fail(
        turn,
        "generate",
        toCharivoError(
          "provider",
          error,
          "Failed to commit the character response",
        ),
      );
      // Keeps the uncommitted reply from being spoken.
      logFailedStop(performance.cancel());
    }
  }

  private fail(
    turn: CascadeTurn,
    stage: "generate" | "tts",
    error: CharivoError,
  ): void {
    this.end(turn, failed(stage, turn.text, error));
  }

  /** `turn` ended on its own, unless a call has ended it first. */
  private end(turn: CascadeTurn, result: BrainTurnResult): void {
    if (this.live === turn) {
      this.live = undefined;
      this.conclude(turn, result);
    }
  }

  /**
   * Ends a turn a call has taken out of `live`, as its performance ended or
   * else `cancelled`. Resolves when its speech has stopped, and rejects when
   * that stop failed.
   */
  private retire(turn: CascadeTurn): Promise<void> {
    const stopped = turn.performance?.cancel() ?? Promise.resolve();
    const result = turn.performance?.result;
    this.conclude(
      turn,
      result
        ? outcome(turn.text, result)
        : { status: "cancelled", text: turn.text },
    );
    return stopped;
  }

  private conclude(turn: CascadeTurn, result: BrainTurnResult): void {
    turn.settle(result);
    if (result.status === "cancelled" && result.heardText === "") {
      undo(turn.replyRollback);
    }
    turn.request?.abort();
    if (result.status === "cancelled") {
      turn.body.emit("turn:cancelled", { turnId: turn.message.id });
    }
  }
}

function abort(preparations: Preparation[]): void {
  for (const { request } of preparations) {
    request?.abort();
  }
}

/** A turn still ends when the manager fails to take its message out again. */
function undo(rollback: HistoryRollback | undefined): void {
  try {
    rollback?.();
  } catch (error) {
    console.error("Failed to roll back a cascade turn's history:", error);
  }
}

function createOutcome(): Pick<BrainTurn, "done"> &
  Pick<CascadeTurn, "settle"> {
  let settle!: (result: BrainTurnResult) => void;
  const done = new Promise<BrainTurnResult>((resolve) => {
    settle = resolve;
  });
  return { done, settle };
}

/** For a stop nobody waits on, so its failure is reported here. */
function logFailedStop(stopped: Promise<void>): void {
  stopped.catch((error: unknown) => {
    console.error("Failed to stop the cancelled turn's speech:", error);
  });
}

/** The turn's outcome from its ended performance. */
function outcome(text: string, result: PerformanceResult): BrainTurnResult {
  switch (result.status) {
    case "completed":
      return { status: "completed", text, heardText: result.heardText };
    case "failed":
      // A string performance fails only at a step, and always with an error.
      return failed(result.failedAt!, text, result.error!);
    case "cancelled":
      return {
        status: "cancelled",
        text,
        ...(result.heardText !== undefined
          ? { heardText: result.heardText }
          : {}),
      };
  }
}

function failed(
  stage: "generate" | "render" | "tts",
  text: string,
  error: CharivoError,
): BrainTurnResult {
  return { status: "failed", stage, text, error };
}

/**
 * The cascade conversation brain: each input that responds is generated by
 * `llm` and performed through the attached body, the reply committed to
 * history once it has rendered and before it is spoken. Attach it with
 * `Charivo.attachBrain()` or `createCharivo({ brain })`. `dispose()` also lets
 * go of the body, so attach it again to use it after that.
 */
export function createCascadeBrain(
  llm: LLMManager,
  options: CascadeBrainOptions = {},
): Required<ConversationBrain> {
  return new CascadeBrain(llm, options.review);
}
