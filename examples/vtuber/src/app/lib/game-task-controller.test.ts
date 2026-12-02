import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { A2ATask, A2ATaskState, AgentCard } from "../../game/a2a";
import type { PlayStyle } from "../../game/play-style";
import {
  GameTaskError,
  type BoardStartRequest,
  type GameTaskClient,
} from "./game-task-client";
import {
  createGameTaskController,
  type GameTaskControllerState,
} from "./game-task-controller";

const POLL_MS = 1_000;

const STYLE: PlayStyle = {
  digest: "Plays carefully.",
  riskMargin: 0.05,
  hesitationMs: 2_500,
  flagMines: true,
  skill: "expert",
  opening: "center",
};
const BEGINNER: BoardStartRequest = {
  difficulty: "beginner",
  playStyle: STYLE,
};
const INTERMEDIATE: BoardStartRequest = {
  difficulty: "intermediate",
  playStyle: STYLE,
};

const card: AgentCard = {
  name: "Minesweeper",
  description: "One board per task",
  version: "0.1.0",
  supportedInterfaces: [
    {
      url: "http://127.0.0.1:3003/a2a",
      protocolBinding: "JSONRPC",
      protocolVersion: "1.0",
    },
  ],
  capabilities: { streaming: false },
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  skills: [],
};

function task(id: string, state: A2ATaskState, text?: string): A2ATask {
  const result: A2ATask = { id, contextId: id, status: { state } };
  if (text !== undefined) {
    result.status.message = {
      messageId: `${id}:m`,
      role: "ROLE_AGENT",
      parts: [{ text }],
    };
  }
  return result;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

function fakeClient() {
  const discovers: Deferred<AgentCard>[] = [];
  const starts: Array<{
    request: BoardStartRequest;
    reply: Deferred<A2ATask>;
  }> = [];
  const gets: Array<{ id: string; reply: Deferred<A2ATask> }> = [];
  const cancels: Array<{ id: string; reply: Deferred<A2ATask> }> = [];
  const client: GameTaskClient = {
    discover: vi.fn(() => {
      const reply = deferred<AgentCard>();
      discovers.push(reply);
      return reply.promise;
    }),
    startBoard: vi.fn((request: BoardStartRequest) => {
      const reply = deferred<A2ATask>();
      starts.push({ request, reply });
      return reply.promise;
    }),
    getTask: vi.fn((id: string) => {
      const reply = deferred<A2ATask>();
      gets.push({ id, reply });
      return reply.promise;
    }),
    cancelTask: vi.fn((id: string) => {
      const reply = deferred<A2ATask>();
      cancels.push({ id, reply });
      return reply.promise;
    }),
  };
  return { client, discovers, starts, gets, cancels };
}

function at<T>(list: T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`nothing at ${index}`);
  return item;
}

function setup() {
  const fake = fakeClient();
  const onChange = vi.fn<(state: GameTaskControllerState) => void>();
  const controller = createGameTaskController({
    client: fake.client,
    pollMs: POLL_MS,
    onChange,
  });
  return { ...fake, controller, onChange, state: () => controller.getState() };
}

/** Connected and discovered. */
async function ready() {
  const ctx = setup();
  ctx.controller.setConnected(true);
  at(ctx.discovers, 0).resolve(card);
  await flush();
  return ctx;
}

/** Connected, discovered, and holding working task t1. */
async function running() {
  const ctx = await ready();
  ctx.controller.start(BEGINNER);
  at(ctx.starts, 0).reply.resolve(task("t1", "TASK_STATE_WORKING"));
  await flush();
  return ctx;
}

describe("createGameTaskController", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("discovery", () => {
    it("starts with nothing enabled", () => {
      const { state } = setup();
      expect(state()).toEqual({
        agentName: null,
        task: null,
        pending: false,
        canStart: false,
        canCancel: false,
        notice: null,
      });
    });

    it("setConnected(true) runs discover() and canStart waits for it", async () => {
      const { controller, client, discovers, state, onChange } = setup();
      controller.setConnected(true);
      expect(client.discover).toHaveBeenCalledTimes(1);
      expect(state().canStart).toBe(false);

      at(discovers, 0).resolve(card);
      await flush();
      expect(state().canStart).toBe(true);
      expect(state().agentName).toBe("Minesweeper");
      expect(onChange).toHaveBeenLastCalledWith(state());
    });

    it("a failed discovery sets notice and leaves canStart false", async () => {
      const { controller, discovers, state } = setup();
      controller.setConnected(true);
      at(discovers, 0).reject(new GameTaskError("Game answered HTTP 404"));
      await flush();
      expect(state().canStart).toBe(false);
      expect(state().notice).toMatch(/HTTP 404/);
    });

    it("setConnected(false) clears agentName and readiness", async () => {
      const { controller, state } = await ready();
      controller.setConnected(false);
      expect(state().agentName).toBeNull();
      expect(state().canStart).toBe(false);
    });

    it("a stale discovery that fails after the new one succeeded changes nothing", async () => {
      const { controller, discovers, state } = setup();
      controller.setConnected(true);
      controller.setConnected(false);
      controller.setConnected(true);
      at(discovers, 1).resolve(card);
      await flush();
      expect(state().canStart).toBe(true);

      at(discovers, 0).reject(new GameTaskError("boom"));
      await flush();
      expect(state().canStart).toBe(true);
      expect(state().notice).toBeNull();
    });

    it("a discovery that succeeds after a disconnect does not enable Start", async () => {
      const { controller, discovers, state } = setup();
      controller.setConnected(true);
      controller.setConnected(false);
      at(discovers, 0).resolve(card);
      await flush();
      expect(state().canStart).toBe(false);
      expect(state().agentName).toBeNull();
    });

    it("a repeated setConnected with the same value does nothing", async () => {
      const { controller, client } = await ready();
      controller.setConnected(true);
      expect(client.discover).toHaveBeenCalledTimes(1);
    });
  });

  describe("start and cancel", () => {
    it("start() claims pending before it returns, so a second start() or cancel() sends nothing", async () => {
      const { controller, client, state } = await ready();
      controller.start(INTERMEDIATE);
      expect(state().pending).toBe(true);
      expect(state().canStart).toBe(false);
      controller.start(BEGINNER);
      controller.cancel();
      expect(client.startBoard).toHaveBeenCalledTimes(1);
      expect(client.startBoard).toHaveBeenCalledWith(INTERMEDIATE);
      expect(client.cancelTask).not.toHaveBeenCalled();
    });

    it("cancel() claims pending, so a second cancel() or a start() sends nothing", async () => {
      const { controller, client, state } = await running();
      controller.cancel();
      expect(state().pending).toBe(true);
      expect(state().canCancel).toBe(false);
      controller.cancel();
      controller.start(INTERMEDIATE);
      expect(client.cancelTask).toHaveBeenCalledTimes(1);
      expect(client.startBoard).toHaveBeenCalledTimes(1);
    });

    it("stores a returned working task and enables Cancel", async () => {
      const { state } = await running();
      expect(state().task?.id).toBe("t1");
      expect(state().pending).toBe(false);
      expect(state().canCancel).toBe(true);
    });

    it("a rejected task sets notice with its reason and keeps a live held task", async () => {
      const { controller, starts, state } = await running();
      controller.start(INTERMEDIATE);
      at(starts, 1).reply.resolve(
        task("t2", "TASK_STATE_REJECTED", "A board is already running."),
      );
      await flush();
      expect(state().notice).toBe("A board is already running.");
      expect(state().task?.id).toBe("t1");
      expect(state().canCancel).toBe(true);
    });

    it("a rejected task replaces a held task that is terminal", async () => {
      const { controller, starts, gets, state } = await running();
      vi.advanceTimersByTime(POLL_MS);
      at(gets, 0).reply.resolve(task("t1", "TASK_STATE_COMPLETED"));
      await flush();
      controller.start(INTERMEDIATE);
      at(starts, 1).reply.resolve(
        task("t2", "TASK_STATE_REJECTED", "Unrecognised command."),
      );
      await flush();
      expect(state().notice).toBe("Unrecognised command.");
      expect(state().task?.id).toBe("t2");
    });

    it("a failed start() sets notice and keeps the held task", async () => {
      const { controller, starts, state } = await running();
      controller.start(INTERMEDIATE);
      at(starts, 1).reply.reject(new GameTaskError("Game unreachable"));
      await flush();
      expect(state().notice).toMatch(/unreachable/);
      expect(state().task?.id).toBe("t1");
      expect(state().pending).toBe(false);
    });

    it("a failed cancel() sets notice and keeps the held task", async () => {
      const { controller, cancels, state } = await running();
      controller.cancel();
      at(cancels, 0).reply.reject(new GameTaskError("not cancelable", -32002));
      await flush();
      expect(state().notice).toMatch(/not cancelable/);
      expect(state().task?.status.state).toBe("TASK_STATE_WORKING");
      expect(state().canCancel).toBe(true);
    });

    it("a successful cancel() stores the canceled task", async () => {
      const { controller, cancels, state } = await running();
      controller.cancel();
      at(cancels, 0).reply.resolve(task("t1", "TASK_STATE_CANCELED"));
      await flush();
      expect(state().task?.status.state).toBe("TASK_STATE_CANCELED");
      expect(state().canCancel).toBe(false);
      expect(state().canStart).toBe(true);
    });

    it("-32001 on cancel() clears the task", async () => {
      const { controller, client, cancels, state } = await running();
      controller.cancel();
      at(cancels, 0).reply.reject(new GameTaskError("Task not found", -32001));
      await flush();
      expect(state().task).toBeNull();
      expect(state().notice).toBe("Task not found");
      expect(state().canCancel).toBe(false);
      vi.advanceTimersByTime(POLL_MS * 5);
      expect(client.getTask).not.toHaveBeenCalled();
    });

    it("a disconnect and reconnect while start() is pending keeps Start claimed, then applies the result", async () => {
      const { controller, client, discovers, starts, state } = await ready();
      controller.start(BEGINNER);
      controller.setConnected(false);
      controller.setConnected(true);
      at(discovers, 1).resolve(card);
      await flush();
      // Still pending: the new connection's discovery does not free Start.
      expect(state().pending).toBe(true);
      expect(state().canStart).toBe(false);
      controller.start(INTERMEDIATE);
      expect(client.startBoard).toHaveBeenCalledTimes(1);

      at(starts, 0).reply.resolve(task("t1", "TASK_STATE_WORKING"));
      await flush();
      expect(state().task?.id).toBe("t1");
      expect(state().pending).toBe(false);
      expect(state().canCancel).toBe(true);
      vi.advanceTimersByTime(POLL_MS);
      expect(client.getTask).toHaveBeenCalledWith("t1");
    });

    it("start() and cancel() do nothing while disconnected", async () => {
      const { controller, client } = await running();
      controller.setConnected(false);
      controller.start(INTERMEDIATE);
      controller.cancel();
      expect(client.startBoard).toHaveBeenCalledTimes(1);
      expect(client.cancelTask).not.toHaveBeenCalled();
    });

    it("setConnected(false) makes canStart and canCancel false at once", async () => {
      const { controller, state, onChange } = await running();
      expect(state().canCancel).toBe(true);
      controller.setConnected(false);
      expect(state().canStart).toBe(false);
      expect(state().canCancel).toBe(false);
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ canStart: false, canCancel: false }),
      );
    });
  });

  describe("polling", () => {
    it("schedules the next getTask pollMs after the previous one settled", async () => {
      const { client, gets } = await running();
      vi.advanceTimersByTime(POLL_MS - 1);
      expect(client.getTask).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(client.getTask).toHaveBeenCalledWith("t1");

      // Still in flight: no second request however long it takes.
      vi.advanceTimersByTime(POLL_MS * 5);
      expect(client.getTask).toHaveBeenCalledTimes(1);

      at(gets, 0).reply.resolve(task("t1", "TASK_STATE_WORKING"));
      await flush();
      vi.advanceTimersByTime(POLL_MS - 1);
      expect(client.getTask).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      expect(client.getTask).toHaveBeenCalledTimes(2);
    });

    it("applies a poll result", async () => {
      const { gets, state } = await running();
      vi.advanceTimersByTime(POLL_MS);
      at(gets, 0).reply.resolve(
        task(
          "t1",
          "TASK_STATE_WORKING",
          "Playing: 30 of 71 safe cells open, 0 guesses",
        ),
      );
      await flush();
      expect(state().task?.status.message?.parts[0]?.text).toBe(
        "Playing: 30 of 71 safe cells open, 0 guesses",
      );
    });

    it("discards a poll result that settles after start() began", async () => {
      const { controller, gets, starts, state } = await running();
      vi.advanceTimersByTime(POLL_MS);
      controller.start(INTERMEDIATE);
      at(gets, 0).reply.resolve(task("t1", "TASK_STATE_COMPLETED"));
      await flush();
      expect(state().task?.status.state).toBe("TASK_STATE_WORKING");
      at(starts, 1).reply.reject(new GameTaskError("boom"));
      await flush();
      expect(state().task?.status.state).toBe("TASK_STATE_WORKING");
    });

    it("a poll that started before cancel() never restores the canceled task", async () => {
      const { controller, gets, cancels, state } = await running();
      vi.advanceTimersByTime(POLL_MS);
      controller.cancel();
      at(cancels, 0).reply.resolve(task("t1", "TASK_STATE_CANCELED"));
      await flush();
      at(gets, 0).reply.resolve(task("t1", "TASK_STATE_WORKING"));
      await flush();
      expect(state().task?.status.state).toBe("TASK_STATE_CANCELED");
      expect(state().canCancel).toBe(false);
    });

    it("a stale poll error is discarded too", async () => {
      const { controller, gets, state } = await running();
      vi.advanceTimersByTime(POLL_MS);
      controller.setConnected(false);
      at(gets, 0).reply.reject(new GameTaskError("Task not found", -32001));
      await flush();
      expect(state().task?.id).toBe("t1");
      expect(state().notice).toBeNull();
    });

    it("discards a poll result that settles after setConnected(false)", async () => {
      const { controller, gets, state } = await running();
      vi.advanceTimersByTime(POLL_MS);
      controller.setConnected(false);
      at(gets, 0).reply.resolve(task("t1", "TASK_STATE_COMPLETED"));
      await flush();
      expect(state().task?.status.state).toBe("TASK_STATE_WORKING");
    });

    it("starts no poll while start() is pending, even past pollMs", async () => {
      const { controller, client, starts } = await running();
      vi.advanceTimersByTime(POLL_MS - 10);
      controller.start(INTERMEDIATE);
      vi.advanceTimersByTime(POLL_MS * 5);
      expect(client.getTask).not.toHaveBeenCalled();

      // The held task is still live, so polling resumes once start() settles.
      at(starts, 1).reply.resolve(task("t2", "TASK_STATE_REJECTED", "busy"));
      await flush();
      vi.advanceTimersByTime(POLL_MS);
      expect(client.getTask).toHaveBeenCalledTimes(1);
    });

    it("sends no getTask between cancel() and its response, and the task stays canceled", async () => {
      const { controller, client, cancels, state } = await running();
      vi.advanceTimersByTime(POLL_MS - 10);
      controller.cancel();
      vi.advanceTimersByTime(POLL_MS * 5);
      expect(client.getTask).not.toHaveBeenCalled();

      at(cancels, 0).reply.resolve(task("t1", "TASK_STATE_CANCELED"));
      await flush();
      vi.advanceTimersByTime(POLL_MS * 5);
      expect(client.getTask).not.toHaveBeenCalled();
      expect(state().task?.status.state).toBe("TASK_STATE_CANCELED");
    });

    it("a poll that settles while cancel() is pending arms no new poll", async () => {
      const { controller, client, gets, cancels, state } = await running();
      vi.advanceTimersByTime(POLL_MS);
      controller.cancel();
      at(gets, 0).reply.resolve(task("t1", "TASK_STATE_WORKING"));
      await flush();
      vi.advanceTimersByTime(POLL_MS * 5);
      expect(client.getTask).toHaveBeenCalledTimes(1);

      at(cancels, 0).reply.resolve(task("t1", "TASK_STATE_CANCELED"));
      await flush();
      vi.advanceTimersByTime(POLL_MS * 5);
      expect(client.getTask).toHaveBeenCalledTimes(1);
      expect(state().task?.status.state).toBe("TASK_STATE_CANCELED");
    });

    it("resumes polling after a failed cancel()", async () => {
      const { controller, client, cancels } = await running();
      controller.cancel();
      at(cancels, 0).reply.reject(new GameTaskError("Game unreachable"));
      await flush();
      vi.advanceTimersByTime(POLL_MS);
      expect(client.getTask).toHaveBeenCalledWith("t1");
    });

    it("keeps one poll in flight when a mutation settles while a stale poll is still out", async () => {
      const { controller, client, gets, cancels } = await running();
      vi.advanceTimersByTime(POLL_MS);
      controller.cancel();
      at(cancels, 0).reply.reject(new GameTaskError("Game unreachable"));
      await flush();
      vi.advanceTimersByTime(POLL_MS * 5);
      expect(client.getTask).toHaveBeenCalledTimes(1);

      // The stale poll is discarded, and the next one follows it by pollMs.
      at(gets, 0).reply.resolve(task("t1", "TASK_STATE_COMPLETED"));
      await flush();
      vi.advanceTimersByTime(POLL_MS);
      expect(client.getTask).toHaveBeenCalledTimes(2);
    });

    it("stops at a terminal state", async () => {
      const { client, gets, state } = await running();
      vi.advanceTimersByTime(POLL_MS);
      at(gets, 0).reply.resolve(task("t1", "TASK_STATE_COMPLETED"));
      await flush();
      expect(state().task?.status.state).toBe("TASK_STATE_COMPLETED");
      vi.advanceTimersByTime(POLL_MS * 5);
      expect(client.getTask).toHaveBeenCalledTimes(1);
    });

    it("stops on disconnect and resumes for a held live task on reconnect", async () => {
      const { controller, client } = await running();
      controller.setConnected(false);
      vi.advanceTimersByTime(POLL_MS * 5);
      expect(client.getTask).not.toHaveBeenCalled();

      controller.setConnected(true);
      vi.advanceTimersByTime(POLL_MS);
      expect(client.getTask).toHaveBeenCalledWith("t1");
    });

    it("keeps polling after a poll error that is not -32001", async () => {
      const { client, gets, state } = await running();
      vi.advanceTimersByTime(POLL_MS);
      at(gets, 0).reply.reject(new GameTaskError("Game unreachable"));
      await flush();
      expect(state().notice).toMatch(/unreachable/);
      expect(state().task?.id).toBe("t1");
      vi.advanceTimersByTime(POLL_MS);
      expect(client.getTask).toHaveBeenCalledTimes(2);
    });

    it("a successful poll clears a notice left by a failed poll", async () => {
      const { gets, state } = await running();
      vi.advanceTimersByTime(POLL_MS);
      at(gets, 0).reply.reject(new GameTaskError("Game unreachable"));
      await flush();
      vi.advanceTimersByTime(POLL_MS);
      at(gets, 1).reply.resolve(task("t1", "TASK_STATE_WORKING"));
      await flush();
      expect(state().notice).toBeNull();
    });

    it("a successful poll clears a notice left by an unreachable game on cancel()", async () => {
      const { controller, cancels, gets, state } = await running();
      controller.cancel();
      at(cancels, 0).reply.reject(new GameTaskError("Game unreachable"));
      await flush();
      vi.advanceTimersByTime(POLL_MS);
      at(gets, 0).reply.resolve(task("t1", "TASK_STATE_WORKING"));
      await flush();
      expect(state().notice).toBeNull();
    });

    it("a successful poll keeps a notice the game itself answered", async () => {
      const { controller, starts, cancels, gets, state } = await running();
      controller.start(INTERMEDIATE);
      at(starts, 1).reply.resolve(
        task("t2", "TASK_STATE_REJECTED", "A board is already running."),
      );
      await flush();
      vi.advanceTimersByTime(POLL_MS);
      at(gets, 0).reply.resolve(task("t1", "TASK_STATE_WORKING"));
      await flush();
      expect(state().notice).toBe("A board is already running.");

      controller.cancel();
      at(cancels, 0).reply.reject(new GameTaskError("not cancelable", -32002));
      await flush();
      vi.advanceTimersByTime(POLL_MS);
      at(gets, 1).reply.resolve(task("t1", "TASK_STATE_WORKING"));
      await flush();
      expect(state().notice).toBe("not cancelable");
    });

    it("-32001 clears the task and stops polling", async () => {
      const { client, gets, state } = await running();
      vi.advanceTimersByTime(POLL_MS);
      at(gets, 0).reply.reject(new GameTaskError("Task not found", -32001));
      await flush();
      expect(state().task).toBeNull();
      expect(state().canCancel).toBe(false);
      vi.advanceTimersByTime(POLL_MS * 5);
      expect(client.getTask).toHaveBeenCalledTimes(1);
    });

    it("dispose() stops everything", async () => {
      const { controller, client, gets, onChange } = await running();
      vi.advanceTimersByTime(POLL_MS);
      controller.dispose();
      onChange.mockClear();
      at(gets, 0).reply.resolve(task("t1", "TASK_STATE_WORKING"));
      await flush();
      vi.advanceTimersByTime(POLL_MS * 5);
      expect(client.getTask).toHaveBeenCalledTimes(1);
      expect(onChange).not.toHaveBeenCalled();

      controller.setConnected(false);
      controller.setConnected(true);
      controller.start(BEGINNER);
      expect(client.discover).toHaveBeenCalledTimes(1);
      expect(client.startBoard).toHaveBeenCalledTimes(1);
    });

    it("dispose() while a mutation is pending ignores its result", async () => {
      const { controller, cancels, onChange } = await running();
      controller.cancel();
      controller.dispose();
      onChange.mockClear();
      at(cancels, 0).reply.resolve(task("t1", "TASK_STATE_CANCELED"));
      await flush();
      expect(onChange).not.toHaveBeenCalled();
    });
  });
});
