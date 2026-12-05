import type { DirectorSnapshot, ShowPlan } from "../../director";
import type { GameViewFrame } from "../../game/protocol";
import { HARU_CHARACTER } from "../lib/character";
import type { BroadcastScene } from "../lib/broadcast-scene";
import { buildTranscript, type ShowLog } from "../lib/show-log";
import { viewerColor } from "../lib/viewer-color";
import {
  BoardGrid,
  describeMines,
  difficultyName,
  STATUS_LABELS,
} from "./BoardView";
import styles from "./BroadcastView.module.css";
import {
  describeCardsLeft,
  HighLowTable,
  HILO_STATUS_LABELS,
} from "./HighLowView";
import { FOCUS_RING } from "./focus-ring";

// No blue and no amber: those are Haru's and the super chat's.
const VIEWER_COLORS = ["#7fe0cf", "#d0a8ff", "#ff9fc6", "#a9e58a", "#8fe3f5"];

/** More than fit in the chat's tallest form; older ones are never drawn. */
const MAX_MESSAGES = 24;

function Chat({ log, scene }: { log: ShowLog; scene: BroadcastScene }) {
  const messages = buildTranscript(log)
    .filter((item) => item.kind === "viewer")
    .slice(-MAX_MESSAGES);
  if (messages.length === 0) return null;
  return (
    <section
      aria-label="Stream chat"
      data-gaze="chat"
      className={`${styles.chat} ${scene === "game" ? styles.gameChat : styles.talkChat}`}
    >
      <ol className={styles.messages}>
        {messages.map((message) => (
          <li
            key={message.key}
            className={message.highlighted ? styles.super : undefined}
          >
            <div className={styles.message}>
              <span
                className={styles.name}
                style={
                  message.highlighted
                    ? undefined
                    : { color: viewerColor(message.viewer, VIEWER_COLORS) }
                }
              >
                <bdi>{message.viewer}</bdi>
              </span>
              {message.highlighted && (
                <span className={styles.superLabel}>Super chat</span>
              )}
              <bdi>{message.text}</bdi>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

type BroadcastViewProps = {
  scene: BroadcastScene;
  view: GameViewFrame | null;
  snapshot: DirectorSnapshot | null;
  plan: ShowPlan;
  log: ShowLog;
  caption: string;
  onExit(): void;
};

/**
 * What viewers see, for OBS to capture: no controls, and nothing about how the
 * show is run. Haru is not drawn here; `Stage` puts her canvas between this
 * view's back and front layers.
 */
export function BroadcastView({
  scene,
  view,
  snapshot,
  plan,
  log,
  caption,
  onExit,
}: BroadcastViewProps) {
  const running = snapshot?.status === "running";
  const title =
    running && snapshot.segmentIndex !== null
      ? plan.segments[snapshot.segmentIndex].title
      : "";
  // The hook keeps the last line until the next show; viewers see it off.
  const subtitle = running ? caption : "";

  return (
    <>
      <div data-broadcast className={styles.letterbox} />
      <div data-gaze-root className={`${styles.frame} ${styles.back}`}>
        <div
          className={`${styles.room} ${scene === "game" ? styles.roomDim : ""}`}
        />
        {scene === "game" && view?.type === "board" ? (
          <section aria-label="Minesweeper board" className={styles.board}>
            <div className={styles.boardHead}>
              <h1 className={styles.title}>{title || "Minesweeper"}</h1>
              <p className={styles.status} data-status={view.status}>
                {difficultyName(view)}, {describeMines(view)}
                {view.status !== "playing" &&
                  `, ${STATUS_LABELS[view.status].toLowerCase()}`}
              </p>
            </div>
            <BoardGrid
              board={view}
              cellFontSize={`${60 / view.cols}cqw`}
              className={styles.grid}
            />
          </section>
        ) : scene === "game" && view?.type === "hilo" ? (
          <section
            aria-label="High-Low deck"
            className={`${styles.board} ${styles.hilo}`}
          >
            <div className={styles.boardHead}>
              <h1 className={styles.title}>{title || "High-Low"}</h1>
              <p className={styles.status} data-status={view.status}>
                Run {view.run}, {describeCardsLeft(view)}
                {view.status !== "playing" &&
                  `, ${HILO_STATUS_LABELS[view.status].toLowerCase()}`}
              </p>
            </div>
            <HighLowTable frame={view} className={styles.hiloTable} />
          </section>
        ) : (
          title && <h1 className={styles.talkTitle}>{title}</h1>
        )}
        <Chat log={log} scene={scene} />
      </div>

      <div className={`${styles.frame} ${styles.front}`}>
        {/* Mounted without its text too: a live region added together with it is
            often not announced. */}
        <div aria-live="polite">
          {subtitle && (
            <div
              className={`${styles.subtitle} ${scene === "talk" ? styles.talkSubtitle : ""}`}
            >
              <span className={styles.speaker}>{HARU_CHARACTER.name}</span>
              <p className={styles.line}>{subtitle}</p>
            </div>
          )}
        </div>
      </div>

      {/* Seen only while it has the keyboard's focus. */}
      <button
        type="button"
        onClick={onExit}
        className={`${styles.exit} rounded-full bg-white px-4 py-2 text-sm font-medium text-gray-900 ${FOCUS_RING}`}
      >
        Leave broadcast view
      </button>
    </>
  );
}
