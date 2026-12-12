// The High-Low match: plays one deck from its first face-up card to its last
// call, or a cancel. Each turn it asks the player, checks the answer
// against the rules and applies it, then publishes through the outbox, which
// holds all of its timing. Whether a turn is decisive comes from the odds and
// the pot here, never from the player.
//
// Turn by turn: every line is one the game waits for, so each turn begins
// only once the last line sent is over or was never started, and one game
// line is outstanding at a time. A decisive call's card also waits for its
// announcement, and every call's card waits for a quiet floor, whoever holds
// it, as the last thing before it turns. A decisive turn's announcement and a
// cash-out wait for a quiet floor too, since their lines are `high` and would
// cut a line in flight. A routine card (a routine turn's
// right call or push) gets its line only every `style.talkEvery` routine
// cards since the deck's last line; every other line is always sent. The
// opening waits for the last game's end line, and for a line a canceled deck
// left being spoken; its own line waits for a quiet floor. The outbox owns
// each wait, and with no show every one ends at once. No turn turns more than one card, so `cascadePauseMs` is not
// used.

import type { Outbox } from "../outbox.ts";
import type { PlayerDecision } from "../player.ts";
import type { GameHiLoFrame } from "../protocol.ts";
import { createHighLow, HIGH_LOW_CALLS } from "./deck.ts";
import type { Call, HighLowAction, HighLowView, Settlement } from "./deck.ts";
import { createHighLowRulePlayer, decisive, legalActions } from "./player.ts";
import type { DecisiveKind, HighLowPlayer } from "./player.ts";
import {
  callIntent,
  deckStartLine,
  deckStateText,
  decisivePendingDraft,
  rankTurn,
} from "./salience.ts";
import type { HighLowStyle } from "./style.ts";

/** The player for one deck, with its LLM usage so far. */
export interface HighLowSeat {
  player: HighLowPlayer;
  usage(): { llmCalls: number; tokens: number };
}

export interface HighLowResult {
  banked: number;
  /** Runs that saw a call. */
  runs: number;
  busts: number;
  cashOuts: number;
  durationMs: number;
  llmCalls: number;
  playerTokens: number;
}

export interface HighLowMatchOptions {
  seed: number;
  /** Which round of the show this deck is; 1 when omitted. */
  round?: number;
  style: HighLowStyle;
  seat: HighLowSeat;
  outbox: Outbox;
  now: () => number;
  /** A one-line progress summary after every applied action. */
  onProgress: (line: string) => void;
  /** Called once, in the turn of the last call. */
  onEnd: (result: HighLowResult) => void;
}

export interface HighLowMatch {
  /** Plays the deck; settles when it ends or is canceled. */
  start(): Promise<void>;
  /** Stops a deck that has not ended; does nothing after the end. */
  cancel(): void;
}

export const CANCELED_DECK_STATE_TEXT =
  "Your deck was canceled. No deck is running.";

type Decision = PlayerDecision<HighLowAction>;
type CallSettlement = Exclude<Settlement, { outcome: "banked" }>;
type BankSettlement = Extract<Settlement, { outcome: "banked" }>;

/** The face-up card and its odds, with the call once it is made. */
export function turnFrame(
  view: HighLowView,
  status: GameHiLoFrame["status"],
  pending?: Call,
): GameHiLoFrame {
  const frame: GameHiLoFrame = {
    type: "hilo",
    rev: view.revision,
    status,
    run: view.run,
    left: view.left,
    calls: view.calls,
    card: view.card,
    higher: view.higher,
    lower: view.lower,
    ifHigher: view.ifHigher,
    ifLower: view.ifLower,
    rungs: view.rungs,
    banked: view.banked,
    trail: view.trail,
  };
  if (pending) frame.pending = pending;
  return frame;
}

/**
 * A call as it was made against `view`, the turn view before it, plus what
 * it settled. The deck's revision grows by one per action, so the frame
 * carries the revision after it without reading the view after it.
 */
export function revealFrame(
  view: HighLowView,
  call: Call,
  settlement: CallSettlement,
): GameHiLoFrame {
  return {
    ...turnFrame(view, view.calls === 1 ? "over" : "playing", call),
    rev: view.revision + 1,
    rungs: settlement.rungs,
    banked: settlement.banked,
    drawn: settlement.drawn,
    outcome: settlement.outcome,
  };
}

/** The turn frame a cash-out follows, with the banked run's rungs and the new total. */
export function bankedFrame(
  view: HighLowView,
  settlement: BankSettlement,
): GameHiLoFrame {
  return {
    ...turnFrame(view, "playing"),
    rev: view.revision + 1,
    rungs: settlement.rungs,
    banked: settlement.banked,
    outcome: "banked",
  };
}

function progressLine(view: HighLowView): string {
  const status = view.status === "over" ? "Over" : "Playing";
  return `${status}: ${HIGH_LOW_CALLS - view.calls} of ${HIGH_LOW_CALLS} calls made, run ${view.run}, ${view.banked} points banked`;
}

export function createHighLowMatch(options: HighLowMatchOptions): HighLowMatch {
  const { seed, style, seat, outbox, now, onProgress, onEnd } = options;
  const round = options.round ?? 1;
  const { timing } = outbox;
  const deck = createHighLow({ seed });
  const rule = createHighLowRulePlayer(style);
  const controller = new AbortController();
  const { signal } = controller;
  // Bumped when the run stops, so a continuation from before cannot act.
  let runToken = 0;
  let phase: "idle" | "running" | "over" = "idle";
  // False while the opening waits for the last game's end line: the screen
  // still shows that game, which a cancel must not replace.
  let moved = false;
  let startedAt = 0;
  let busts = 0;
  let cashOuts = 0;
  // Routine cards turned since the deck's last line.
  let quietCards = 0;

  const holdMs = Math.min(
    Math.max(style.hesitationMs, timing.guessHoldMinMs),
    timing.guessHoldMaxMs,
  );

  /** Whether a result awaited under `token` at `revision` may still act. */
  const live = (token: number, revision: number) =>
    token === runToken && !signal.aborted && deck.view().revision === revision;

  /**
   * Applies a checked action against `view` and publishes it; returns the id
   * of the line the outbox sent for it, or null for a silent card.
   */
  function play(
    decision: Decision,
    view: HighLowView,
    kind: DecisiveKind | null,
  ): string | null {
    const result = deck.apply(decision.action);
    // Every action reaching here was checked against the legal actions.
    if (!result.ok)
      throw new Error(`match applied an illegal action: ${result.reason}`);
    const { settlement } = result;
    if (settlement.outcome === "bust") busts++;
    if (settlement.outcome === "banked") cashOuts++;
    const after = deck.view();
    // View, then state, then the line, so a line never starts against the
    // previous move's context. A settlement other than a bank is a call's.
    outbox.view(
      settlement.outcome === "banked"
        ? bankedFrame(view, settlement)
        : revealFrame(view, decision.action as Call, settlement),
    );
    outbox.state(deckStateText(after));
    // The deck's last call is its end line, always sent. Every turn's line is
    // offered here, a decisive call's result just after its announcement, so
    // this is where the routine count starts over.
    const routineCard =
      kind === null && settlement.outcome !== "bust" && view.calls > 1;
    let id: string | null = null;
    if (!routineCard || ++quietCards >= style.talkEvery) {
      quietCards = 0;
      id = outbox.offer(rankTurn({ view, decision, kind, settlement }));
    }
    onProgress(progressLine(after));
    if (after.status === "over") {
      phase = "over";
      runToken++;
      const usage = seat.usage();
      onEnd({
        banked: after.banked,
        // The last call's run; a bust on it starts a run that sees no call.
        runs: view.run,
        busts,
        cashOuts,
        durationMs: now() - startedAt,
        llmCalls: usage.llmCalls,
        playerTokens: usage.tokens,
      });
    }
    return id;
  }

  /** Whether `action` is a legal answer for this turn. */
  function acceptable(
    action: HighLowAction,
    view: HighLowView,
    routine: HighLowAction | null,
  ): boolean {
    if (routine !== null) return action === routine;
    return legalActions(view).includes(action);
  }

  /**
   * The player's decision, or the rule pick when it throws or answers wrong;
   * null once stale. `routine` is the rule's call on a routine turn.
   */
  async function decide(
    token: number,
    view: HighLowView,
    routine: HighLowAction | null,
    deadlineAt: number,
  ): Promise<Decision | null> {
    let decision: Decision | null = null;
    let why: string;
    try {
      decision = await seat.player.decide(view, { signal, deadlineAt });
      why = routine !== null ? "not the routine call" : "illegal action";
    } catch {
      // The error is never read: an LLM player's may carry provider text.
      why = "player threw";
    }
    if (!live(token, view.revision)) return null;
    if (decision && acceptable(decision.action, view, routine)) return decision;
    console.warn(`Player decision replaced by the rule pick: ${why}`);
    const pick = await rule.decide(view, { signal, deadlineAt });
    if (!live(token, view.revision)) return null;
    return { ...pick, by: "fallback" };
  }

  async function run(token: number): Promise<void> {
    // The last game's end line outlives it, so she finishes it before this
    // deck opens. Awaited only when pending: with none, the first frame is
    // sent in the turn of start().
    if (outbox.endPending()) {
      await outbox.ended(signal);
      if (token !== runToken || signal.aborted) return;
    }
    const first = deck.view();
    moved = true;
    outbox.view(turnFrame(first, "playing"));
    outbox.state(deckStateText(first));
    // The deck opens as its segment's cue is spoken, often behind a viewer's
    // answer too: offered then, its line would run out its TTL in the queue.
    await outbox.free(signal);
    if (token !== runToken || signal.aborted) return;
    let id = outbox.offer([deckStartLine(first, round)]);

    while (token === runToken) {
      let revision = deck.view().revision;
      // The last line sent holds every turn, a silent card's included.
      await outbox.settled(id, signal);
      await outbox.wait(timing.moveCadenceMs, signal);
      if (!live(token, revision)) return;

      const view = deck.view();
      revision = view.revision;
      const kind = decisive(view, style);

      if (kind === null) {
        const deadlineAt = now() + timing.moveCadenceMs;
        const routine = await rule.decide(view, { signal, deadlineAt });
        const decision = await decide(token, view, routine.action, deadlineAt);
        if (decision === null) return;
        // The rule never cashes out on a routine turn.
        outbox.view(turnFrame(view, "playing", decision.action as Call));
        await outbox.wait(timing.pendingMinShowMs, signal);
        // Last, so a line that starts during the highlight still holds the card.
        await outbox.free(signal);
        if (!live(token, revision)) return;
        id = play(decision, view, null);
        continue;
      }

      // A decisive turn: the face reacts, and once the decision is in, either
      // the pending call goes out, its announcement once the floor is quiet,
      // and the card turns after the hold, the announcement's end and a quiet
      // floor, or the cash-out shows after the hold and a quiet floor, turning
      // no card. On the deck's first turn the
      // opening frame already shows this turn, and a repeat could re-animate
      // the panel.
      const open = turnFrame(view, "playing");
      if (outbox.lastView() !== JSON.stringify(open)) outbox.view(open);
      const turnStart = now();
      outbox.reflex(decisivePendingDraft(kind));
      const decision = await decide(token, view, null, turnStart + holdMs);
      if (decision === null) return;
      const { action } = decision;
      if (action === "cash-out") {
        await outbox.wait(turnStart + holdMs - now(), signal);
        await outbox.free(signal);
        if (!live(token, revision)) return;
        id = play(decision, view, kind);
        continue;
      }
      const decidedAt = now();
      outbox.view(turnFrame(view, "playing", action));
      await outbox.free(signal);
      if (!live(token, revision)) return;
      const intent = outbox.offer([
        callIntent(view, { ...decision, action }, kind),
      ]);
      const revealAt = Math.max(
        turnStart + holdMs,
        decidedAt + timing.pendingMinShowMs,
      );
      await outbox.wait(revealAt - now(), signal);
      await outbox.settled(intent, signal);
      await outbox.free(signal);
      if (!live(token, revision)) return;
      id = play(decision, view, kind);
    }
  }

  return {
    async start() {
      if (phase !== "idle") return;
      phase = "running";
      startedAt = now();
      try {
        await run(runToken);
      } catch (error) {
        // An abort rejects the pending wait; that is the cancel, not a fault.
        if (!signal.aborted) throw error;
      }
    },

    cancel() {
      if (phase === "over") return;
      phase = "over";
      runToken++;
      controller.abort();
      outbox.reset();
      if (!moved) return;
      outbox.view(turnFrame(deck.view(), "canceled"));
      outbox.state(CANCELED_DECK_STATE_TEXT);
    },
  };
}
