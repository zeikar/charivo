import type { TTSPlayer } from "@charivo/core";

const ENDPOINT = "/api/tts";
/** Long enough for the server to load its model, which took up to 13 s. */
export const TRIAL_TIMEOUT_MS = 25_000;

/** The player for this page load: the local voice if it works, else Web Speech. */
export async function loadTTSPlayer(signal: AbortSignal): Promise<TTSPlayer> {
  if (await localVoiceWorks(signal)) {
    const { createRemoteTTSPlayer } = await import("@charivo/tts/remote");
    return createRemoteTTSPlayer({ apiEndpoint: ENDPOINT, streaming: true });
  }
  const { createWebTTSPlayer } = await import("@charivo/tts/web");
  return createWebTTSPlayer();
}

/**
 * Speaks a short line to nobody. A server that answers may still be downloading
 * its model or fail to load it, and loading it now spares the first line the
 * wait.
 */
async function localVoiceWorks(signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Hi." }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(TRIAL_TIMEOUT_MS)]),
    });
    const audio = await response.arrayBuffer();
    if (response.ok && audio.byteLength > 0) return true;
    console.info(
      `Local voice unavailable (${response.status}): using Web Speech`,
    );
  } catch (error) {
    if (!signal.aborted) {
      console.warn("Local voice unavailable: using Web Speech", error);
    }
  }
  return false;
}
