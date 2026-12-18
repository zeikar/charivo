import { afterEach, describe, expect, it, vi } from "vitest";
import { withRequestTimeout } from "../src/request-timeout";

afterEach(() => {
  vi.useRealTimers();
});

const options = { timeoutMs: 1_000, timeoutMessage: "timed out" };

describe("withRequestTimeout", () => {
  it("rejects with the abort reason, and nothing unhandled, when the request throws synchronously under an already aborted signal", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const reason = new Error("gone");

    try {
      await expect(
        withRequestTimeout(
          () => {
            throw new Error("bad input");
          },
          { ...options, signal: AbortSignal.abort(reason) },
        ),
      ).rejects.toBe(reason);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("rejects with a synchronous throw from the request", async () => {
    await expect(
      withRequestTimeout(() => {
        throw new Error("bad input");
      }, options),
    ).rejects.toThrow("bad input");
  });

  it.each([
    ["resolves", () => Promise.resolve("ok")],
    ["times out", () => new Promise<string>(() => {})],
  ])(
    "stops listening to the caller's signal once the request %s",
    async (_label, makeRequest) => {
      vi.useFakeTimers();
      const caller = new AbortController();
      const removeListener = vi.spyOn(caller.signal, "removeEventListener");

      const request = withRequestTimeout(makeRequest, {
        ...options,
        signal: caller.signal,
      }).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(1_000);
      await request;

      expect(removeListener).toHaveBeenCalledWith(
        "abort",
        expect.any(Function),
      );
    },
  );
});
