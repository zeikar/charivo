import { useId, useMemo, type ReactNode } from "react";

import type {
  DirectorLogEntry,
  DirectorSnapshot,
  DirectorStatus,
  Line,
  ShowEvent,
  ShowPlan,
} from "../../director";
import { textOfMessage, type A2ATask } from "../../game/a2a";
import { DIFFICULTIES, type Difficulty } from "../../game/minesweeper/board";
import type { GameUrgency } from "../../game/protocol";
import type { GameActivity, GameLink } from "../hooks/useGameLink";
import type { GameClientStatus } from "../lib/game-client";
import { GAME_IDS, GAMES, type GameLock } from "../lib/games";
import { describeDecision, eventsByLine, type ShowLog } from "../lib/show-log";
import { describeSegment } from "../lib/show-plan";
import { FOCUS_RING } from "./focus-ring";

const DARK_FOCUS_RING = `${FOCUS_RING} focus-visible:ring-offset-slate-950`;

const TONES = {
  neutral: "bg-slate-400/15 text-slate-300",
  info: "bg-sky-400/15 text-sky-300",
  good: "bg-emerald-400/15 text-emerald-300",
  warn: "bg-amber-400/15 text-amber-300",
  bad: "bg-red-400/15 text-red-300",
} as const;

type Tone = keyof typeof TONES;

const STATUS_STYLES: Record<DirectorStatus, { label: string; tone: Tone }> = {
  ready: { label: "Ready", tone: "neutral" },
  running: { label: "Running", tone: "good" },
  finished: { label: "Finished", tone: "info" },
  stopped: { label: "Stopped", tone: "neutral" },
  failed: { label: "Failed", tone: "bad" },
};

const SOURCE_LABELS: Record<Line["source"], string> = {
  chat: "Chat line",
  agent: "Agent line",
  idle: "Idle filler",
  segment: "Segment cue",
};

// The idle cue lives only in the line's input.
function idleCueText(line: Line): string {
  return line.input.text;
}

function describeEvent(event: ShowEvent, line: Line | null): string {
  switch (event.kind) {
    case "chat":
      return `${event.highlighted ? "Super chat" : "Chat"} from ${event.viewer}: ${event.text}`;
    case "agent":
      return `Event from ${event.source}, ${event.priority} priority: ${event.text}`;
    case "segment":
      return `Cue for ${event.segment.title}: ${event.segment.cue}`;
    case "idle":
      return line ? `Idle cue: ${idleCueText(line)}` : "Idle tick";
  }
}

function describeLine(line: Line, events: Map<string, ShowEvent>): string {
  // The idle cue is on the line itself, so it needs no event.
  if (line.source === "idle") return `Idle cue: ${idleCueText(line)}`;
  const event = events.get(line.id);
  switch (event?.kind) {
    case "chat":
      return `Chat from ${event.viewer}: ${event.text}`;
    case "agent":
      return `${event.source}: ${event.text}`;
    case "segment":
      return `Cue for ${event.segment.title}`;
    default:
      // The decision that made this line has fallen off the capped log.
      return SOURCE_LABELS[line.source];
  }
}

interface EntryView {
  tags: { label: string; tone: Tone }[];
  text: string;
  /** A failed line's failure message. */
  failure?: string;
}

function describeEntry(
  entry: DirectorLogEntry,
  events: Map<string, ShowEvent>,
  plan: ShowPlan,
): EntryView {
  switch (entry.kind) {
    case "decision": {
      const { decision } = entry;
      const accepted = decision.kind === "ignore" ? null : decision.line;
      const tone: Tone =
        decision.kind === "ignore"
          ? "neutral"
          : decision.kind === "interrupt"
            ? "bad"
            : "info";
      return {
        tags: [{ label: describeDecision(decision), tone }],
        text: describeEvent(entry.event, accepted),
      };
    }
    case "line-start":
      return {
        tags: [{ label: "Started", tone: "good" }],
        text: describeLine(entry.line, events),
      };
    case "line-end": {
      const { result } = entry;
      const tags: EntryView["tags"] =
        result.status === "completed"
          ? [{ label: "Completed", tone: "good" }]
          : result.status === "cancelled"
            ? [{ label: "Cancelled", tone: "warn" }]
            : [{ label: "Failed", tone: "bad" }];
      if (entry.leak) tags.push({ label: "Cue leak", tone: "bad" });
      return {
        tags,
        text: describeLine(entry.line, events),
        failure:
          result.status === "failed" ? (result.error ?? "unknown") : undefined,
      };
    }
    case "line-dropped":
      return {
        tags: [{ label: "Dropped", tone: "warn" }],
        text: `${describeLine(entry.line, events)} (${entry.reason})`,
      };
    case "segment":
      return {
        tags: [{ label: "Segment", tone: "info" }],
        text: describeSegment(plan, entry.index),
      };
    case "error":
      return { tags: [{ label: "Error", tone: "bad" }], text: entry.message };
  }
}

function Label({ children }: { children: ReactNode }) {
  return (
    <div className="text-[11px] font-semibold tracking-wide text-slate-400">
      {children}
    </div>
  );
}

function Toggle({
  label,
  checked,
  onChange,
  describedBy,
}: {
  label: string;
  checked: boolean;
  onChange(checked: boolean): void;
  describedBy?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-describedby={describedBy}
      onClick={() => onChange(!checked)}
      className={`flex cursor-pointer items-center gap-2.5 rounded-full text-sm text-slate-200 ${DARK_FOCUS_RING}`}
    >
      <span
        aria-hidden
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
          checked ? "bg-blue-500" : "bg-slate-600"
        }`}
      >
        <span
          className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
            checked ? "translate-x-[18px]" : "translate-x-0.5"
          }`}
        />
      </span>
      {label}
    </button>
  );
}

const GAME_STATUS_STYLES: Record<
  GameClientStatus,
  { label: string; tone: Tone }
> = {
  off: { label: "Off", tone: "neutral" },
  connecting: { label: "Connecting", tone: "info" },
  connected: { label: "Connected", tone: "good" },
  disconnected: { label: "Disconnected: retrying", tone: "warn" },
};

const URGENCY_TONES: Record<GameUrgency, Tone> = {
  low: "neutral",
  normal: "info",
  high: "warn",
};

const GAME_DIFFICULTIES: ReadonlyArray<{ value: Difficulty; label: string }> = (
  ["beginner", "intermediate"] as const
).map((value) => {
  const { cols, rows, mines } = DIFFICULTIES[value];
  const name = value[0].toUpperCase() + value.slice(1);
  return { value, label: `${name} (${cols}x${rows}, ${mines} mines)` };
});

const GAME_LOCK_REASONS: Record<GameLock, string> = {
  task: "locked while a task is live",
  starting: "locked while the show starts",
  show: "locked while the show is on this game",
};

function describeTask(task: A2ATask): string {
  const state = task.status.state.replace("TASK_STATE_", "").toLowerCase();
  const progress = task.status.message
    ? textOfMessage(task.status.message)
    : "";
  const artifact = (task.artifacts ?? [])
    .flatMap((item) => item.parts)
    .map((part) => part.text ?? "")
    .filter((text) => text !== "")
    .join(" ");
  return [`Task ${state}`, progress, artifact && `Result: ${artifact}`]
    .filter((part) => part !== "")
    .join(" · ");
}

function describeGameActivity(activity: GameActivity): EntryView {
  switch (activity.kind) {
    case "message": {
      const { message } = activity;
      if (message.type === "context") {
        return {
          tags: [{ label: "Context", tone: "neutral" }],
          text: message.text,
        };
      }
      return {
        tags: [
          { label: "Notify", tone: "info" },
          {
            label: `${message.urgency}, TTL ${message.ttlMs / 1000} s`,
            tone: URGENCY_TONES[message.urgency],
          },
        ],
        text: `${message.id}: ${message.text}`,
      };
    }
    case "reflex":
      return {
        tags: [
          activity.expressionId === null
            ? { label: "Reflex unmapped", tone: "warn" }
            : { label: "Reflex", tone: "good" },
        ],
        text: `${activity.id}: ${activity.affect} -> ${
          activity.expressionId ?? "no expression"
        }, held ${activity.holdMs} ms`,
      };
    case "expired":
      return {
        tags: [{ label: "Expired", tone: "warn" }],
        text: `${activity.id}: arrived ${activity.lateByMs} ms past its TTL`,
      };
    case "offline-note":
      return {
        tags: [{ label: "Offline note", tone: "warn" }],
        text: "Replaced the game state in history with an offline note",
      };
    case "rejected":
      return {
        tags: [{ label: "Rejected", tone: "bad" }],
        text: `Frame rejected: ${activity.reason}`,
      };
    case "error":
      return {
        tags: [{ label: "Error", tone: "bad" }],
        text: activity.message,
      };
  }
}

export function GameSection({
  game,
  gameLock,
  autoplay,
}: {
  game: GameLink;
  gameLock: GameLock | null;
  autoplay: boolean;
}) {
  const lockHintId = useId();
  const startHintId = useId();
  // Only High-Low's decks are paced by the fit; a board may still be started
  // by hand between Minesweeper's automatic ones.
  const autoStart = autoplay && game.game === "high-low";
  const startable = game.task.canStart && !autoStart;
  const status = GAME_STATUS_STYLES[game.status];
  const { task } = game;
  const picked = GAMES[game.game];

  return (
    <div className="space-y-3 border-t border-white/10 pt-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Label>Game</Label>
        <span
          role="status"
          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${TONES[status.tone]}`}
        >
          {status.label}
        </span>
        {task.agentName !== null && (
          <span className="min-w-0 break-words text-slate-300">
            {task.agentName}
          </span>
        )}
        <div className="ml-auto">
          <Toggle
            label="Live game"
            checked={game.enabled}
            onChange={game.setEnabled}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Game"
          value={game.game}
          disabled={gameLock !== null}
          aria-describedby={gameLock !== null ? lockHintId : undefined}
          onChange={(event) => {
            const next = GAME_IDS.find((id) => id === event.target.value);
            if (next) game.setGame(next);
          }}
          className={`cursor-pointer rounded-full bg-slate-800 px-2.5 py-1 text-xs text-slate-100 ring-1 ring-white/10 disabled:cursor-not-allowed disabled:opacity-50 ${DARK_FOCUS_RING}`}
        >
          {GAME_IDS.map((id) => (
            <option key={id} value={id}>
              {GAMES[id].label}
            </option>
          ))}
        </select>
        {gameLock !== null && (
          <span id={lockHintId} className="text-slate-500">
            {GAME_LOCK_REASONS[gameLock]}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {game.game === "minesweeper" && (
          <select
            aria-label="Difficulty"
            value={game.settings.minesweeper.difficulty}
            onChange={(event) => {
              const picked = GAME_DIFFICULTIES.find(
                (item) => item.value === event.target.value,
              );
              if (picked) {
                game.setSettings("minesweeper", { difficulty: picked.value });
              }
            }}
            className={`cursor-pointer rounded-full bg-slate-800 px-2.5 py-1 text-xs text-slate-100 ring-1 ring-white/10 ${DARK_FOCUS_RING}`}
          >
            {GAME_DIFFICULTIES.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          aria-disabled={!startable}
          aria-describedby={autoStart ? startHintId : undefined}
          onClick={() => {
            if (startable) game.start();
          }}
          className={`cursor-pointer rounded-full bg-gradient-to-r from-blue-500 to-blue-600 px-3 py-1 text-xs font-medium text-white shadow-sm transition-all hover:from-blue-600 hover:to-blue-700 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 ${DARK_FOCUS_RING}`}
        >
          Start {picked.taskNoun}
        </button>
        {autoStart && (
          <span id={startHintId} className="text-slate-500">
            starts automatically while the show is on its game
          </span>
        )}
        <button
          type="button"
          aria-disabled={!task.canCancel}
          onClick={() => {
            if (task.canCancel) game.cancelTask();
          }}
          className={`cursor-pointer rounded-full bg-red-500 px-3 py-1 text-xs font-medium text-white shadow-sm transition-all hover:bg-red-600 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 ${DARK_FOCUS_RING}`}
        >
          Cancel
        </button>
      </div>

      <div>
        <p className="break-words text-slate-200">
          {task.task ? describeTask(task.task) : "No task"}
        </p>
        {/* Always mounted, so a new notice is announced; empty, it takes no space. */}
        <p role="status" className="break-words text-amber-300">
          {task.notice}
        </p>
      </div>

      <div className="min-w-0 space-y-1.5">
        <Label>Recent game events, newest first</Label>
        {game.activity.length === 0 ? (
          <p className="text-slate-500">Nothing yet</p>
        ) : (
          <ol
            aria-label="Recent game events"
            tabIndex={0}
            className={`max-h-48 space-y-1.5 overflow-y-auto rounded pr-1 ${DARK_FOCUS_RING}`}
          >
            {game.activity.map(({ seq, at, activity }) => {
              const view = describeGameActivity(activity);
              return (
                <li key={seq} className="flex gap-2">
                  <time className="shrink-0 tabular-nums text-slate-500">
                    {new Date(at).toLocaleTimeString()}
                  </time>
                  <div className="min-w-0 break-words text-slate-200">
                    {view.tags.map((tag) => (
                      <span
                        key={tag.label}
                        className={`mr-1.5 inline-block rounded-full px-1.5 py-px text-[10px] font-medium ${TONES[tag.tone]}`}
                      >
                        {tag.label}
                      </span>
                    ))}
                    {view.text}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}

type DirectorPanelProps = {
  snapshot: DirectorSnapshot | null;
  log: ShowLog;
  plan: ShowPlan;
  scriptedViewers: boolean;
  scriptedGameEvents: boolean;
  onScriptedViewersChange(enabled: boolean): void;
  onScriptedGameEventsChange(enabled: boolean): void;
  game: GameLink;
  /** Why the Game select is locked; null when it is not. */
  gameLock: GameLock | null;
  /** The show's autoplay runs the game; High-Low's Start is off then. */
  autoplay: boolean;
};

export function DirectorPanel({
  snapshot,
  log,
  plan,
  scriptedViewers,
  scriptedGameEvents,
  onScriptedViewersChange,
  onScriptedGameEventsChange,
  game,
  gameLock,
  autoplay,
}: DirectorPanelProps) {
  const pausedHintId = useId();
  const events = useMemo(() => eventsByLine(log), [log]);
  const status = snapshot ? STATUS_STYLES[snapshot.status] : null;
  const counters = snapshot?.counters;
  const counterItems: [string, number][] = [
    ["Lines spoken", counters?.linesSpoken ?? 0],
    ["Cancelled", counters?.linesCancelled ?? 0],
    ["Failed", counters?.linesFailed ?? 0],
    ["Ignored", counters?.eventsIgnored ?? 0],
    ["Cue leaks", counters?.cueLeaks ?? 0],
  ];
  const queue = snapshot?.queue ?? [];
  const segmentIndex = snapshot?.segmentIndex ?? null;
  // Newest first, so the latest decision is in view without scrolling.
  const recent = useMemo(
    () =>
      log.entries
        .map((entry, i) => ({
          entry,
          key: log.dropped + i,
          view: describeEntry(entry, events, plan),
        }))
        .reverse(),
    [log, events, plan],
  );

  return (
    <section
      aria-label="Director"
      className="min-w-0 rounded-2xl bg-slate-950 text-slate-100 ring-1 ring-white/10 lg:col-start-1 lg:row-start-2"
    >
      <div className="flex items-center gap-3 border-b border-white/10 px-4 py-3">
        <h2 className="text-sm font-semibold tracking-wide">Director</h2>
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
            TONES[status?.tone ?? "neutral"]
          }`}
        >
          {status?.label ?? "Not started"}
        </span>
      </div>

      <div className="space-y-4 px-4 py-3 text-xs">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="min-w-0 space-y-1">
            <Label>Current segment</Label>
            <div className="text-sm font-medium text-slate-100">
              {segmentIndex !== null
                ? describeSegment(plan, segmentIndex)
                : "None"}
            </div>
          </div>
          <div className="min-w-0 space-y-1">
            <Label>Line in flight</Label>
            <div className="break-words text-sm font-medium text-slate-100">
              {snapshot?.inFlight
                ? describeLine(snapshot.inFlight, events)
                : "None"}
            </div>
          </div>
        </div>

        <div className="grid gap-4 border-t border-white/10 pt-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="min-w-0 space-y-1.5">
            <Label>Queue ({queue.length})</Label>
            {queue.length === 0 ? (
              <p className="text-slate-500">Empty</p>
            ) : (
              <ol className="list-decimal space-y-1 pl-4 text-slate-200">
                {queue.map((line) => (
                  <li key={line.id} className="break-words">
                    {describeLine(line, events)}
                  </li>
                ))}
              </ol>
            )}
          </div>

          <div className="min-w-0 space-y-1.5">
            <Label>Decision log, newest first</Label>
            {recent.length === 0 ? (
              <p className="text-slate-500">Nothing yet</p>
            ) : (
              <ol
                aria-label="Decision log"
                tabIndex={0}
                className={`max-h-64 space-y-1.5 overflow-y-auto rounded pr-1 ${DARK_FOCUS_RING}`}
              >
                {recent.map(({ entry, key, view }) => (
                  <li key={key} className="flex gap-2">
                    <time className="shrink-0 tabular-nums text-slate-500">
                      {new Date(entry.at).toLocaleTimeString()}
                    </time>
                    <div className="min-w-0 break-words text-slate-200">
                      {view.tags.map((tag) => (
                        <span
                          key={tag.label}
                          className={`mr-1.5 inline-block rounded-full px-1.5 py-px text-[10px] font-medium ${TONES[tag.tone]}`}
                        >
                          {tag.label}
                        </span>
                      ))}
                      {view.text}
                      {view.failure !== undefined && (
                        <div className="text-red-300">
                          Failure: {view.failure}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>

        <dl className="flex flex-wrap gap-x-5 gap-y-1.5 border-t border-white/10 pt-3">
          {counterItems.map(([label, value]) => (
            <div key={label} className="flex items-baseline gap-1.5">
              <dt className="text-slate-400">{label}</dt>
              <dd className="font-semibold tabular-nums text-slate-100">
                {value}
              </dd>
            </div>
          ))}
        </dl>

        <GameSection game={game} gameLock={gameLock} autoplay={autoplay} />

        <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-white/10 pt-3">
          <Toggle
            label="Scripted viewers"
            checked={scriptedViewers}
            onChange={onScriptedViewersChange}
          />
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Toggle
              label="Scripted game events"
              checked={scriptedGameEvents}
              onChange={onScriptedGameEventsChange}
              describedBy={
                game.status === "connected" ? pausedHintId : undefined
              }
            />
            {game.status === "connected" && (
              <span id={pausedHintId} className="text-slate-500">
                paused while the game is connected
              </span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
