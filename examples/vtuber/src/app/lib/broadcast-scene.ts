import type { DirectorSnapshot, ShowPlan } from "../../director";

export type BroadcastScene = "game" | "talk";

/**
 * The board takes the picture while there is one, except from the goodbye on.
 */
export function broadcastScene(
  hasBoard: boolean,
  snapshot: DirectorSnapshot | null,
  plan: ShowPlan,
): BroadcastScene {
  const ending =
    snapshot?.status === "finished" ||
    (snapshot?.status === "running" &&
      snapshot.segmentIndex !== null &&
      plan.segments[snapshot.segmentIndex].kind === "ending");
  return hasBoard && !ending ? "game" : "talk";
}
