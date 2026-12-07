"use client";

import { useRef } from "react";

import { BoardView } from "./components/BoardView";
import { BroadcastView } from "./components/BroadcastView";
import { ChatPanel } from "./components/ChatPanel";
import { DirectorPanel } from "./components/DirectorPanel";
import { HighLowView } from "./components/HighLowView";
import { ShowBar } from "./components/ShowBar";
import { Stage } from "./components/Stage";
import { useBoardAutoplay } from "./hooks/useBoardAutoplay";
import { useBroadcastView } from "./hooks/useBroadcastView";
import { useGaze } from "./hooks/useGaze";
import { useGameLink } from "./hooks/useGameLink";
import { useVtuberShow } from "./hooks/useVtuberShow";
import { autoplayControls } from "./lib/board-autoplay";
import { broadcastScene } from "./lib/broadcast-scene";
import { gameLocked, visibleView } from "./lib/games";

export default function Home() {
  const canvasContainerRef = useRef<HTMLDivElement>(null);
  const game = useGameLink();
  const show = useVtuberShow({ canvasContainerRef, game: game.bridge });
  useBoardAutoplay({ show, game });
  useGaze({ show, view: game.view, stageRef: canvasContainerRef });
  const canStart =
    show.portReady && show.lifecycle === "idle" && !show.needsReload;
  const canStop = show.lifecycle === "running";
  const autoplay = autoplayControls(show.lifecycle, show.snapshot, show.plan);
  const gameLock = gameLocked(game.task, show.lifecycle, show.plan);
  const { broadcast, enter, exit } = useBroadcastView();
  const view = visibleView(game.view, game.game);
  const scene = broadcast
    ? broadcastScene(view !== null, show.snapshot, show.plan)
    : null;

  // Everything but the stage goes inert in the broadcast view, which covers it.
  // It all stays mounted: the stage holds the canvas, the chat its draft.
  return (
    <div
      className={
        broadcast ? "h-[100dvh] overflow-hidden" : "min-h-[100dvh] bg-white"
      }
    >
      {scene && (
        <BroadcastView
          scene={scene}
          view={view}
          snapshot={show.snapshot}
          plan={show.plan}
          log={show.log}
          caption={show.caption}
          onExit={exit}
        />
      )}

      <div inert={broadcast} className="contents">
        <ShowBar
          status={show.status}
          snapshot={show.snapshot}
          plan={show.plan}
          lifecycle={show.lifecycle}
          canStart={canStart}
          canStop={canStop}
          onStart={() => void show.startShow()}
          onStop={() => void show.stopShow()}
          onBroadcast={enter}
        />
      </div>

      {/* DOM order is the narrow-screen order: stage, board, chat, director. */}
      {/* From lg up, the first row fits the stage and board, and the second
          takes whatever else the chat column needs. */}
      <main className="mx-auto grid max-w-7xl grid-cols-1 gap-4 px-4 py-4 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)] lg:grid-rows-[auto_1fr] xl:grid-cols-[minmax(0,1fr)_22rem]">
        {/* The board sits beside the stage from xl up, below it before that. */}
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:col-start-1 lg:row-start-1 xl:grid-cols-[minmax(0,1fr)_30rem]">
          <Stage
            canvasContainerRef={canvasContainerRef}
            portReady={show.portReady}
            caption={show.caption}
            needsReload={show.needsReload}
            error={show.error}
            snapshot={show.snapshot}
            broadcastScene={scene}
          />
          <div inert={broadcast} className="contents">
            {view?.type === "hilo" ? (
              <HighLowView frame={view} />
            ) : (
              <BoardView board={view} />
            )}
          </div>
        </div>

        <div inert={broadcast} className="contents">
          <ChatPanel
            log={show.log}
            canSend={canStop}
            onSend={show.submitChat}
          />
          <DirectorPanel
            snapshot={show.snapshot}
            log={show.log}
            plan={show.plan}
            scriptedViewers={show.scriptedViewers}
            scriptedGameEvents={show.scriptedGameEvents}
            onScriptedViewersChange={show.setScriptedViewers}
            onScriptedGameEventsChange={show.setScriptedGameEvents}
            game={game}
            gameLock={gameLock}
            autoplay={autoplay}
          />
        </div>
      </main>
    </div>
  );
}
