// The attention policy, in one place. decide() is pure: the Director owns
// every piece of state it reads, passes it in through PolicyView, and updates
// that state itself after acting on the decision.

import {
  agentEventInput,
  directorCueInput,
  viewerChatInput,
} from "./line-input";
import type {
  AgentEvent,
  AgentPriority,
  ChatEvent,
  Decision,
  DirectorConfig,
  Line,
  LineSource,
  Segment,
  SegmentEvent,
  ShowEvent,
} from "./types";

/**
 * Line ranks. Higher is spoken first. The ending cue ranks last: it closes
 * the show and finishing clears the queue, so whatever was accepted before
 * it must be spoken first.
 */
export const PRIORITY = {
  endingCue: -1,
  segmentCue: 4,
  /** Highlighted chat and `high` agent events. */
  urgent: 3,
  /** Chat and `normal` agent events. */
  normal: 2,
  /** `low` agent events. */
  low: 1,
  idle: 0,
} as const;

const AGENT_RANK: Record<AgentPriority, number> = {
  high: PRIORITY.urgent,
  normal: PRIORITY.normal,
  low: PRIORITY.low,
};

export interface PolicyView {
  running: boolean;
  now: number;
  /**
   * The id a line created by this decision gets. Passing it in keeps decide()
   * pure; the Director moves to a fresh id only when a line was created.
   */
  lineId: string;
  /** Source of the line whose speak() is unsettled, or null. */
  inFlightSource: LineSource | null;
  /** The agent whose event the line in flight answers, when it is one. */
  inFlightAgent: string | null;
  /** Lines waiting in the speech queue, per source. */
  pending: Readonly<Record<LineSource, number>>;
  /**
   * Agent lines below urgent priority, per agent: what that agent's urgent
   * event drops from the queue, so they do not count against its cap.
   */
  overtakable: ReadonlyMap<string, number>;
  /**
   * The earliest time the pacing rules let any line start (the last start plus
   * the line interval, or the failure backoff); -Infinity when none applies.
   */
  earliestStartAt: number;
  /** Last accepted chat time, per viewer. */
  lastChatAt: ReadonlyMap<string, number>;
  /** Last accepted agent event time, per agent `source`. */
  lastAgentAt: ReadonlyMap<string, number>;
  /**
   * Last interrupt of either kind, or null when none has happened. Set it
   * when the interrupt decision is made, not when it settles: decide() is
   * pure and would otherwise allow a second interrupt of the same filler.
   */
  lastInterruptAt: number | null;
  segment: Segment | null;
  /** True once the ending cue has been accepted: no new chat or agent event is. */
  ending: boolean;
}

export function decide(
  event: ShowEvent,
  view: PolicyView,
  config: DirectorConfig,
): Decision {
  if (!view.running) return { kind: "ignore", reason: "show-not-running" };
  // Anything accepted now would be queued behind the ending cue, which goes
  // last, or be wiped when the show finishes.
  if (view.ending && (event.kind === "chat" || event.kind === "agent")) {
    return { kind: "ignore", reason: "show-ending" };
  }

  switch (event.kind) {
    case "chat":
      return decideChat(event, view, config);
    case "agent":
      return decideAgent(event, view, config);
    case "idle":
      return decideIdle(view);
    case "segment":
      return decideSegment(event, view);
  }
}

function decideChat(
  event: ChatEvent,
  view: PolicyView,
  config: DirectorConfig,
): Decision {
  if (isBlank(event.text)) return { kind: "ignore", reason: "empty" };
  const highlighted = event.highlighted === true;
  if (
    !highlighted &&
    within(view.lastChatAt.get(event.viewer), config.viewerCooldownMs, view.now)
  ) {
    return { kind: "ignore", reason: "viewer-cooldown" };
  }
  if (view.pending.chat >= config.maxPendingChat) {
    return { kind: "ignore", reason: "queue-full" };
  }
  const line: Line = {
    id: view.lineId,
    source: "chat",
    priority: highlighted ? PRIORITY.urgent : PRIORITY.normal,
    input: viewerChatInput(event.viewer, event.text),
    createdAt: view.now,
  };
  return highlighted ? urgent(line, view, config) : { kind: "enqueue", line };
}

// Same three rules as chat, keyed by the free-form `source` string; no name
// is treated differently from another.
function decideAgent(
  event: AgentEvent,
  view: PolicyView,
  config: DirectorConfig,
): Decision {
  if (isBlank(event.text)) return { kind: "ignore", reason: "empty" };
  const deadline =
    typeof event.expiresAt === "number" && Number.isFinite(event.expiresAt)
      ? event.expiresAt
      : null;
  // The queue drops a line once `expiresAt < now`. An event whose deadline
  // falls before the earliest permitted start would be dropped unspoken, so it
  // is ignored here: cutting idle speech for it would leave only silence.
  if (
    deadline !== null &&
    deadline < Math.max(view.now, view.earliestStartAt)
  ) {
    return { kind: "ignore", reason: "expired" };
  }
  const high = event.priority === "high";
  if (
    !high &&
    within(view.lastAgentAt.get(event.source), config.agentCooldownMs, view.now)
  ) {
    return { kind: "ignore", reason: "source-cooldown" };
  }
  const input = agentEventInput(event.source, event.text);
  const dropped = high ? (view.overtakable.get(input.source) ?? 0) : 0;
  if (view.pending.agent - dropped >= config.maxPendingAgent) {
    return { kind: "ignore", reason: "queue-full" };
  }
  const line: Line = {
    id: view.lineId,
    source: "agent",
    priority: AGENT_RANK[event.priority],
    input,
    createdAt: view.now,
    // An event is about a moment in the world; once old it is no longer news.
    expiresAt: Math.min(deadline ?? Infinity, view.now + config.agentMaxAgeMs),
  };
  return high
    ? urgent(line, view, config, input.source)
    : { kind: "enqueue", line };
}

function decideIdle(view: PolicyView): Decision {
  const waiting = Object.values(view.pending).some((count) => count > 0);
  if (view.inFlightSource !== null || waiting) {
    return { kind: "ignore", reason: "not-silent" };
  }
  // The Director can run with no segment started (an empty plan), so the cue
  // must not depend on one.
  const cue = view.segment
    ? `Chat is quiet. Keep the current topic, "${view.segment.title}", going with one short new thought.`
    : "Chat is quiet. Keep the stream going with one short new thought.";
  return {
    kind: "enqueue",
    line: {
      id: view.lineId,
      source: "idle",
      priority: PRIORITY.idle,
      input: directorCueInput(cue),
      createdAt: view.now,
    },
  };
}

// Discarding queued idle filler on a segment start is the Director's job
// (queue.removeWhere); the policy only creates the cue.
function decideSegment(event: SegmentEvent, view: PolicyView): Decision {
  return {
    kind: "enqueue",
    line: {
      id: view.lineId,
      source: "segment",
      priority:
        event.segment.kind === "ending"
          ? PRIORITY.endingCue
          : PRIORITY.segmentCue,
      input: directorCueInput(event.segment.cue),
      createdAt: view.now,
    },
  };
}

// Cut off: idle filler, and for an agent's urgent event, a line about that
// agent's own earlier news, which the new event overtakes. Anything else in
// flight was chosen on purpose (a viewer's chat, a cue), so the urgent line
// waits its turn in the queue. An `interrupt` does not jump the queue either:
// the Director pushes the line, cuts, then drains by priority, so a queued
// segment or ending cue still goes first.
function urgent(
  line: Line,
  view: PolicyView,
  config: DirectorConfig,
  agent?: string,
): Decision {
  const overtakes =
    view.inFlightSource === "idle" ||
    (agent !== undefined &&
      view.inFlightSource === "agent" &&
      view.inFlightAgent === agent);
  const canInterrupt =
    overtakes &&
    !within(view.lastInterruptAt, config.interruptCooldownMs, view.now);
  return { kind: canInterrupt ? "interrupt" : "enqueue", line };
}

function isBlank(text: string): boolean {
  return text.trim() === "";
}

/** True when `since` is set and less than `windowMs` before `now`. */
function within(
  since: number | null | undefined,
  windowMs: number,
  now: number,
): boolean {
  return since !== null && since !== undefined && now - since < windowMs;
}
