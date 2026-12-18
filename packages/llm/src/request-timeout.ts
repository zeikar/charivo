import { CharivoStateError, CharivoTimeoutError } from "@charivo/core";

/** setTimeout's ceiling: a longer delay fires after about 1 ms instead. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/** Throws for a `timeoutMs` that setTimeout would not honor. */
export function checkTimeoutMs(timeoutMs: number, owner: string): number {
  if (
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > MAX_TIMEOUT_MS
  ) {
    throw new CharivoStateError(
      `${owner}: timeoutMs must be a positive number of ms up to ${MAX_TIMEOUT_MS}, got ${timeoutMs}`,
    );
  }
  return timeoutMs;
}

export interface RequestTimeoutOptions {
  timeoutMs: number;
  /** CharivoTimeoutError message when the timeout fires. */
  timeoutMessage: string;
  /** The caller's cancellation, e.g. `LLMCallOptions.signal`. */
  signal?: AbortSignal;
}

/**
 * Runs an SDK request with a signal that aborts on timeout or when the
 * caller's `signal` does, instead of only abandoning the wrapper promise: the
 * SDK stops waiting and stops retrying, and the aborted request becomes a
 * cancellation request to the server, which frees a local model server that
 * runs one request at a time. Work the server already accepted before the
 * abort may still be billed.
 *
 * A timeout rejects with `CharivoTimeoutError`; a caller's abort rejects with
 * the signal's reason, unwrapped.
 */
export async function withRequestTimeout<T>(
  makeRequest: (signal: AbortSignal) => Promise<T>,
  { timeoutMs, timeoutMessage, signal }: RequestTimeoutOptions,
): Promise<T> {
  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  // Each stop rejects before it aborts the request, so the race settles with
  // the stop's reason, not with the SDK's own abort error.
  const stopped = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new CharivoTimeoutError(timeoutMessage));
      controller.abort();
    }, timeoutMs);

    if (signal) {
      onAbort = () => {
        reject(signal.reason);
        controller.abort(signal.reason);
      };
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }
  });

  try {
    // A synchronous throw still has to reach the race, which is what handles
    // `stopped` when the caller's signal was already aborted.
    let request: Promise<T>;
    try {
      request = makeRequest(controller.signal);
    } catch (error) {
      request = Promise.reject(error);
    }
    // `stopped` first: when both have already settled, the stop wins.
    return await Promise.race([stopped, request]);
  } finally {
    clearTimeout(timeoutId);
    if (onAbort) {
      signal?.removeEventListener("abort", onAbort);
    }
  }
}
