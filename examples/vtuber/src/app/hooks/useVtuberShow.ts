"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  createCharivo,
  getErrorMessage,
  type BuiltInTTSManager,
  type Charivo,
  type ConversationBrain,
  type GazeCoordinates,
  type ReactionHandle,
  type RenderManager,
} from "@charivo/core";
import { createLLMAvatarClassifier } from "@charivo/avatar";
import { createTTSManager } from "@charivo/tts";

import {
  createCharivoCascadePort,
  type CharivoCascadePort,
} from "../../adapters/charivo-cascade-port";
import {
  createDirector,
  createPushSource,
  type Director,
  type DirectorSnapshot,
  type PushSource,
  type ShowPlan,
} from "../../director";
import { SHOW_MAX_HISTORY_TURNS } from "../api/demo-limits";
import {
  HARU_AFFECT_MAP,
  HARU_CHARACTER,
  HARU_MODEL_PATH,
} from "../lib/character";
import { FAKE_GAME_EVENT_SCRIPT } from "../lib/fake-game-events";
import { FAKE_VIEWER_SCRIPT } from "../lib/fake-viewers";
import { createLineReaction } from "../lib/line-reaction";
import { createReplyReview } from "../lib/reply-review";
import { createScriptedSource } from "../lib/scripted-source";
import { DEFAULT_SHOW_PLAN, SHOW_DIRECTOR_CONFIG } from "../lib/show-plan";
import { loadTTSPlayer } from "../lib/tts-player";
import {
  appendToShowLog,
  EMPTY_SHOW_LOG,
  latestSegmentStart,
  type ShowLog,
} from "../lib/show-log";

/** Where the show is in its run. */
export type ShowLifecycle = "idle" | "starting" | "running" | "stopping";

export type CharacterStatus = "speaking" | "thinking" | "idle" | "failed";

/** What one run of the setup effect built; replaced whole on a remount. */
interface Session {
  brain: ConversationBrain;
  body: Charivo;
  tts: BuiltInTTSManager;
  port: CharivoCascadePort;
}

export interface VtuberShow {
  portReady: boolean;
  lifecycle: ShowLifecycle;
  /** True once the port's audio could not be stopped; only a reload recovers. */
  needsReload: boolean;
  snapshot: DirectorSnapshot | null;
  /**
   * When the current segment started, from the Director's own `segment` log
   * entry; null before the show's first segment.
   */
  segmentStartedAt: number | null;
  /** The plan every show runs. */
  plan: ShowPlan;
  /** The current show's log; emptied when a new show starts. */
  log: ShowLog;
  status: CharacterStatus;
  caption: string;
  error: string | null;
  scriptedViewers: boolean;
  scriptedGameEvents: boolean;
  setScriptedViewers(enabled: boolean): void;
  setScriptedGameEvents(enabled: boolean): void;
  startShow(): Promise<void>;
  stopShow(): Promise<void>;
  /** Turns Haru's gaze until the next call; null gives it up. */
  look(gaze: GazeCoordinates | null): void;
  /** Dropped unless a show is running. */
  submitChat(message: {
    viewer: string;
    text: string;
    highlighted: boolean;
  }): void;
}

export function useVtuberShow({
  canvasContainerRef,
}: {
  canvasContainerRef: RefObject<HTMLDivElement | null>;
}): VtuberShow {
  const [portReady, setPortReady] = useState(false);
  const [lifecycle, setLifecycleState] = useState<ShowLifecycle>("idle");
  const [needsReload, setNeedsReload] = useState(false);
  const [snapshot, setSnapshot] = useState<DirectorSnapshot | null>(null);
  // Not read from `log`: the cap can drop the segment entry mid-segment.
  const [segmentStartedAt, setSegmentStartedAt] = useState<number | null>(null);
  const [log, setLog] = useState<ShowLog>(EMPTY_SHOW_LOG);
  const [scriptedViewers, setScriptedViewersState] = useState(true);
  const [scriptedGameEvents, setScriptedGameEventsState] = useState(true);
  const [audioActive, setAudioActive] = useState(false);
  const [caption, setCaption] = useState("");
  const [error, setError] = useState<string | null>(null);

  const sessionRef = useRef<Session | null>(null);
  // The single claim on the port: startShow and stopShow read it
  // synchronously, so a double click cannot slip past a pending state update.
  const lifecycleRef = useRef<ShowLifecycle>("idle");
  const directorRef = useRef<Director | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const chatSourceRef = useRef<PushSource | null>(null);
  // Read by the scripted sources as each entry comes due, so a toggle takes
  // effect mid-show without restarting it.
  const scriptedViewersRef = useRef(true);
  const scriptedGameEventsRef = useRef(true);

  const setLifecycle = useCallback((next: ShowLifecycle) => {
    lifecycleRef.current = next;
    setLifecycleState(next);
  }, []);

  const setScriptedViewers = useCallback((enabled: boolean) => {
    scriptedViewersRef.current = enabled;
    setScriptedViewersState(enabled);
  }, []);

  const setScriptedGameEvents = useCallback((enabled: boolean) => {
    scriptedGameEventsRef.current = enabled;
    setScriptedGameEventsState(enabled);
  }, []);

  // A port stays unusable for good, so this only ever turns needsReload on;
  // the setup effect turns it off when it builds a new port.
  const checkUsable = useCallback((session: Session) => {
    if (sessionRef.current === session && !session.port.isUsable()) {
      setNeedsReload(true);
    }
  }, []);

  // Gives up the claim, but only for the Director that still holds it: a
  // continuation that resumes after a newer show started must not end that one.
  const releaseDirector = useCallback(
    (director: Director) => {
      if (directorRef.current !== director) return;
      unsubscribeRef.current?.();
      unsubscribeRef.current = null;
      directorRef.current = null;
      setLifecycle("idle");
    },
    [setLifecycle],
  );

  useEffect(() => {
    const container = canvasContainerRef.current;
    if (!container) return;

    // Iki sizes its drawing buffer to the canvas's CSS box, so the canvas
    // fills the stage's.
    const canvas = document.createElement("canvas");
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    container.replaceChildren(canvas);

    let disposed = false;
    let renderManager: RenderManager | null = null;
    let charivo: Charivo | null = null;
    let port: CharivoCascadePort | null = null;

    // Before createCharivo the render manager has no owner to destroy it.
    const destroyOrphanRenderManager = async () => {
      try {
        await renderManager?.destroy();
      } catch (destroyError) {
        console.error("Failed to destroy the renderer:", destroyError);
      }
    };

    const ttsTrial = new AbortController();

    const setup = async () => {
      try {
        // Started first, because trying the local voice can take as long as
        // loading its model. Awaited below; a failure before that must not
        // also surface as an unhandled rejection.
        const ttsPlayerReady = loadTTSPlayer(ttsTrial.signal);
        ttsPlayerReady.catch(() => {});

        // Loaded on the client only: the Iki renderer reaches for browser
        // globals as its module loads.
        const [
          { createIkiRenderer },
          { createRenderManager },
          { createLLMManager, createCascadeBrain },
          { createRemoteLLMClient },
        ] = await Promise.all([
          import("@charivo/render-iki"),
          import("@charivo/render"),
          import("@charivo/llm"),
          import("@charivo/llm/remote"),
        ]);
        if (disposed) return;

        const renderer = createIkiRenderer({ canvas });
        // No canvas option, so no mouse: the show decides where she looks.
        renderManager = createRenderManager(renderer);
        await renderManager.initialize();
        await renderManager.loadModel(HARU_MODEL_PATH);
        if (disposed) {
          await destroyOrphanRenderManager();
          return;
        }

        const catalog = renderer.getAvatarControlCatalog();

        // The route runs Gemini or OpenAI (VTUBER_LLM_PROVIDER). Gemini folds
        // every system message into its system instruction, so directions go
        // as user turns, which is harmless on OpenAI (see docs/guide/llm.md).
        const llm = createLLMManager(
          createRemoteLLMClient({ apiEndpoint: "/api/chat" }),
          { maxHistoryTurns: SHOW_MAX_HISTORY_TURNS, directionRole: "user" },
        );
        const classify = createLineReaction(
          createLLMAvatarClassifier(
            createRemoteLLMClient({ apiEndpoint: "/api/chat" }),
          ),
          catalog,
          (reactionError) => {
            console.error("[avatar] classification failed:", reactionError);
          },
        );
        // Withholds a reply that repeats a cue, and gives any other its face,
        // motion and voice style before it is spoken, from a request of its
        // own.
        const brain = createCascadeBrain(llm, {
          review: createReplyReview(classify),
        });

        const ttsPlayer = await ttsPlayerReady;
        if (disposed) {
          await destroyOrphanRenderManager();
          return;
        }

        // No await from here to the ready flag: once Charivo exists the
        // cleanup owns every manager through charivo.dispose(), and nothing
        // in between can be left half-built by a cleanup that runs mid-way.
        const tts = createTTSManager(ttsPlayer);
        const instance = createCharivo({
          renderer: renderManager,
          brain,
          tts,
          character: HARU_CHARACTER,
        });
        instance.setAffectMap(HARU_AFFECT_MAP);
        charivo = instance;
        port = createCharivoCascadePort(brain);

        instance.on("tts:audio:start", () => {
          if (!disposed) setAudioActive(true);
        });
        instance.on("tts:audio:end", () => {
          if (!disposed) setAudioActive(false);
        });
        instance.on("performance:start", ({ origin, text }) => {
          if (origin !== "cascade" || text === undefined) return;
          console.log("[avatar] line:", text);
          if (!disposed) setCaption(text);
        });
        // The bus event is a selection, not confirmation that the renderer
        // played it.
        instance.on("avatar:expression", ({ expressionId, source }) => {
          console.log(
            "[avatar] expression selected:",
            expressionId,
            `(source: ${source ?? "app"})`,
          );
        });
        instance.on("avatar:motion", ({ group, index }) => {
          console.log("[avatar] motion selected:", `${group}[${index}]`);
        });

        sessionRef.current = {
          brain,
          body: instance,
          tts,
          port,
        };
        setNeedsReload(false);
        setError(null);
        setPortReady(true);
      } catch (setupError) {
        if (!charivo) await destroyOrphanRenderManager();
        if (!disposed) {
          console.error("Failed to set up the stage:", setupError);
          setError(getErrorMessage(setupError));
        }
      }
    };

    void setup();

    return () => {
      disposed = true;
      ttsTrial.abort();
      if (sessionRef.current?.port === port) sessionRef.current = null;
      setPortReady(false);
      setAudioActive(false);
      setSnapshot(null);
      setCaption("");

      // A show mid-stop is released by its own stopShow once stop() settles.
      const director = directorRef.current;
      if (director) {
        void director.stop();
        if (lifecycleRef.current === "running") releaseDirector(director);
      }

      if (container.contains(canvas)) container.removeChild(canvas);

      // Setup still running: it sees `disposed` at its next check and
      // destroys the render manager itself.
      if (!charivo) return;
      // Stops and disposes TTS and destroys the render manager, each even
      // when an earlier step failed.
      charivo.dispose().catch((disposeError: unknown) => {
        console.error("Failed to dispose Charivo:", disposeError);
      });
    };
  }, [canvasContainerRef, releaseDirector]);

  const startShow = useCallback(async () => {
    const session = sessionRef.current;
    if (
      !session ||
      !session.port.isUsable() ||
      lifecycleRef.current !== "idle"
    ) {
      return;
    }
    setLifecycle("starting");
    setError(null);

    try {
      await session.tts.prepareAudio();
    } catch (prepareError) {
      setLifecycle("idle");
      setError(getErrorMessage(prepareError));
      return;
    }
    if (sessionRef.current !== session) {
      setLifecycle("idle");
      return;
    }

    // A new show starts from an empty conversation, not the last show's.
    session.brain.clearHistory();
    setCaption("");
    setLog(EMPTY_SHOW_LOG);
    setSegmentStartedAt(null);
    // Fresh sources per show: the scripts replay from this Start.
    const chatSource = createPushSource();
    chatSourceRef.current = chatSource;
    const director = createDirector({
      port: session.port,
      plan: DEFAULT_SHOW_PLAN,
      config: SHOW_DIRECTOR_CONFIG,
      sources: [
        chatSource,
        createScriptedSource(
          FAKE_VIEWER_SCRIPT,
          () => scriptedViewersRef.current,
        ),
        createScriptedSource(
          FAKE_GAME_EVENT_SCRIPT,
          () => scriptedGameEventsRef.current,
        ),
      ],
    });
    directorRef.current = director;
    unsubscribeRef.current = director.subscribe((next, entries) => {
      if (sessionRef.current !== session) return;
      setSnapshot(next);
      setSegmentStartedAt((current) => latestSegmentStart(entries, current));
      if (entries.length > 0) {
        setLog((current) => appendToShowLog(current, entries));
      }
      checkUsable(session);
      if (
        (next.status === "finished" || next.status === "failed") &&
        lifecycleRef.current === "running"
      ) {
        releaseDirector(director);
      }
    });
    // Before start(): a show that ends inside start() is then released by
    // the listener above rather than left marked running.
    setLifecycle("running");
    director.start();
  }, [checkUsable, releaseDirector, setLifecycle]);

  const stopShow = useCallback(async () => {
    const director = directorRef.current;
    if (!director || lifecycleRef.current !== "running") return;
    const session = sessionRef.current;
    setLifecycle("stopping");
    await director.stop();
    if (session) checkUsable(session);
    releaseDirector(director);
  }, [checkUsable, releaseDirector, setLifecycle]);

  // The Director stops its sources when the show ends, so the push source
  // drops a message sent before Start or after the end.
  const submitChat = useCallback<VtuberShow["submitChat"]>(
    ({ viewer, text, highlighted }) => {
      chatSourceRef.current?.push({ kind: "chat", viewer, text, highlighted });
    },
    [],
  );

  const gazeRef = useRef<ReactionHandle | null>(null);
  const look = useCallback((gaze: GazeCoordinates | null) => {
    const body = sessionRef.current?.body;
    if (!gaze || !body) {
      gazeRef.current?.release();
      gazeRef.current = null;
      return;
    }
    // Ambient: any other claim on the gaze is about something that happened.
    gazeRef.current = body.react({
      source: "show-gaze",
      gaze,
      hold: "until-release",
      priority: "ambient",
    });
  }, []);

  let status: CharacterStatus = "idle";
  if (audioActive) status = "speaking";
  else if (snapshot?.status === "failed") status = "failed";
  else if (snapshot?.inFlight) status = "thinking";

  return {
    portReady,
    lifecycle,
    needsReload,
    snapshot,
    segmentStartedAt,
    plan: DEFAULT_SHOW_PLAN,
    log,
    status,
    caption,
    error,
    scriptedViewers,
    scriptedGameEvents,
    setScriptedViewers,
    setScriptedGameEvents,
    startShow,
    stopShow,
    look,
    submitChat,
  };
}
