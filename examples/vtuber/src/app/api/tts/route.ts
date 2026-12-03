import { createMlxAudioTTSProvider } from "@charivo/server/mlx-audio";
import { NextResponse, type NextRequest } from "next/server";
import { refuseCaller } from "../caller-check";
import { CHAT_REPLY_MAX_CHARS } from "../demo-limits";

/** A style is one short phrase; a longer one is not from this app. */
const INSTRUCTIONS_MAX_CHARS = 300;

// The server `pnpm tts` starts, at the provider's default address. The request
// has no model field to read, so a caller cannot make it load another model.
const provider = createMlxAudioTTSProvider({ language: "english" });

export async function POST(request: NextRequest) {
  const refusal = refuseCaller(request);
  if (refusal) return refusal;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  // The voice is the provider's: the remote player always sends one, an OpenAI
  // name when the character has none. Its speed has no counterpart here.
  const { text: rawText, instructions } = (body ?? {}) as {
    text?: unknown;
    instructions?: unknown;
  };
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (text === "" || text.length > CHAT_REPLY_MAX_CHARS) {
    return NextResponse.json(
      { error: `text must be 1 to ${CHAT_REPLY_MAX_CHARS} characters` },
      { status: 400 },
    );
  }
  if (
    instructions !== undefined &&
    (typeof instructions !== "string" ||
      instructions.length > INSTRUCTIONS_MAX_CHARS)
  ) {
    return NextResponse.json(
      {
        error: `instructions must be a string of at most ${INSTRUCTIONS_MAX_CHARS} characters`,
      },
      { status: 400 },
    );
  }

  try {
    // Stopping the line in the browser stops the synthesis too.
    const speech = await provider.generateSpeechStream(
      text,
      { instructions },
      request.signal,
    );
    const { sampleRate, channels } = speech.format;
    // A failure after this point breaks the stream, which the player reports.
    return new NextResponse(speech.body, {
      headers: {
        "Content-Type": `audio/pcm; rate=${sampleRate}; channels=${channels}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    // One line, because a page load without the server, which is optional,
    // lands here too.
    if (!request.signal.aborted) console.error(`Local TTS error: ${error}`);
    return NextResponse.json(
      { error: "Failed to generate speech" },
      { status: 502 },
    );
  }
}
