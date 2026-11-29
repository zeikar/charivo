import { describe, expect, it } from "vitest";
import {
  A2A_TASK_NOT_CANCELABLE,
  A2A_TASK_NOT_FOUND,
  A2A_VERSION_NOT_SUPPORTED,
  JSONRPC_INVALID_PARAMS,
  JSONRPC_METHOD_NOT_FOUND,
  JSONRPC_PARSE_ERROR,
  parseAgentCard,
  parseTask,
  textOfMessage,
  type A2ATask,
  type JsonRpcResponse,
} from "./a2a";
import { createGameBrain } from "./brain";
import { GAME_CONTEXT_KEY, parseGameFrame } from "./protocol";
import type { GameMessage } from "./protocol";

function setup() {
  let clock = 1_700_000_000_000;
  let counter = 0;
  const published: GameMessage[] = [];
  const brain = createGameBrain({
    now: () => clock,
    newTaskId: () => `task-${++counter}`,
    onMessage: (message) => published.push(message),
  });
  let rpcId = 0;
  const call = (method: string, params?: unknown, version = "1.0") =>
    brain.handleRpc(
      JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
      version,
    );
  const send = (text: string) =>
    call("SendMessage", {
      message: {
        messageId: `m${rpcId + 1}`,
        role: "ROLE_USER",
        parts: [{ text }],
      },
    });
  return {
    brain,
    published,
    call,
    send,
    advance: (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  };
}

function resultOf(response: JsonRpcResponse): unknown {
  if (!("result" in response)) throw new Error("expected a result");
  return response.result;
}

function codeOf(response: JsonRpcResponse): number {
  if (!("error" in response)) throw new Error("expected an error");
  return response.error.code;
}

function taskOf(response: JsonRpcResponse): A2ATask {
  const result = resultOf(response) as { task?: unknown } | undefined;
  const parsed = parseTask(result && "task" in result ? result.task : result);
  if (!parsed.success) throw new Error(parsed.reason);
  return parsed.task;
}

describe("the task lifecycle", () => {
  it("starts a level as a working task", () => {
    const { send } = setup();
    const task = taskOf(send("start level 2"));
    expect(task.id).toBe("task-1");
    expect(task.status.state).toBe("TASK_STATE_WORKING");
  });

  it("shows progress in the status message after some ticks", () => {
    const { send, call, brain } = setup();
    const { id } = taskOf(send("start level 2"));
    brain.tick();
    brain.tick();
    brain.tick();
    const task = taskOf(call("GetTask", { id }));
    expect(task.status.state).toBe("TASK_STATE_WORKING");
    expect(textOfMessage(task.status.message!)).toContain("beat 3 of 8");
  });

  it("completes after the last tick with one text artifact", () => {
    const { send, call, brain } = setup();
    const { id } = taskOf(send("start level 1"));
    for (let i = 0; i < 8; i += 1) brain.tick();
    const task = taskOf(call("GetTask", { id }));
    expect(task.status.state).toBe("TASK_STATE_COMPLETED");
    expect(task.artifacts).toHaveLength(1);
    expect(
      textOfMessage({
        ...task.status.message!,
        parts: task.artifacts![0].parts,
      }),
    ).toContain("cleared");
  });

  it("cancels a working task and stops the sim", () => {
    const { send, call, brain } = setup();
    const { id } = taskOf(send("start level 1"));
    brain.tick();
    const task = taskOf(call("CancelTask", { id }));
    expect(task.status.state).toBe("TASK_STATE_CANCELED");
    expect(taskOf(call("GetTask", { id })).status.state).toBe(
      "TASK_STATE_CANCELED",
    );
  });

  it("publishes a terminal context while handling the cancel, once", () => {
    const { send, call, brain, published } = setup();
    const { id } = taskOf(send("start level 1"));
    brain.tick();
    expect(published).toEqual([]);
    call("CancelTask", { id });
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      type: "context",
      key: GAME_CONTEXT_KEY,
    });
    expect(published[0].text.toLowerCase()).toContain("canceled");
    expect(brain.tick()).toEqual([]);
    expect(published).toHaveLength(1);
  });

  it("still publishes it when a new level starts before the next tick", () => {
    const { send, call, brain, published } = setup();
    const { id } = taskOf(send("start level 1"));
    brain.tick();
    call("CancelTask", { id });
    send("start level 2");
    expect(published).toHaveLength(1);
    expect(brain.tick()[0]).toMatchObject({ type: "context" });
  });

  it("publishes nothing for a refused cancel", () => {
    const { send, call, published } = setup();
    const { id } = taskOf(send("start level 1"));
    call("CancelTask", { id });
    call("CancelTask", { id });
    expect(published).toHaveLength(1);
  });

  it("says the level completed in the final beat's context", () => {
    const { send, brain } = setup();
    send("start level 1");
    let last = "";
    for (let i = 0; i < 8; i += 1) {
      for (const message of brain.tick()) {
        if (message.type === "context") last = message.text;
      }
    }
    expect(last.toLowerCase()).toContain("complete");
  });

  it("allows a new level after the previous one ended", () => {
    const { send, call, brain } = setup();
    const { id } = taskOf(send("start level 1"));
    call("CancelTask", { id });
    expect(taskOf(send("start level 3")).status.state).toBe(
      "TASK_STATE_WORKING",
    );
    expect(brain.tick().length).toBeGreaterThan(0);
  });
});

describe("tick", () => {
  it("returns nothing with no level running", () => {
    expect(setup().brain.tick()).toEqual([]);
  });

  it("returns one context under the state key per beat", () => {
    const { send, brain } = setup();
    send("start level 1");
    for (let i = 0; i < 8; i += 1) {
      const contexts = brain
        .tick()
        .filter((message) => message.type === "context");
      expect(contexts).toHaveLength(1);
      expect(contexts[0]).toMatchObject({ key: GAME_CONTEXT_KEY });
    }
  });

  it("stamps each notify with now() and <task id>:<beat index>", () => {
    const { send, brain, advance, now } = setup();
    const { id } = taskOf(send("start level 1"));
    const notifies: { id: string; sentAt: number }[] = [];
    for (let i = 0; i < 8; i += 1) {
      advance(6_000);
      for (const message of brain.tick()) {
        if (message.type === "notify") {
          notifies.push({ id: message.id, sentAt: message.sentAt });
          expect(message.sentAt).toBe(now());
        }
      }
    }
    expect(notifies.map((n) => n.id)).toEqual([
      `${id}:1`,
      `${id}:3`,
      `${id}:4`,
      `${id}:5`,
      `${id}:7`,
    ]);
  });

  it("emits only messages that pass parseGameFrame once serialized", () => {
    const { send, brain } = setup();
    send("start level 3");
    for (let i = 0; i < 8; i += 1) {
      for (const message of brain.tick()) {
        const parsed = parseGameFrame(JSON.stringify(message));
        expect(parsed).toEqual({ success: true, message });
      }
    }
  });

  it("replays the same texts under new ids when a level is played twice", () => {
    const { send, brain } = setup();
    const play = () => {
      send("start level 2");
      const out = [];
      for (let i = 0; i < 8; i += 1) out.push(...brain.tick());
      return out;
    };
    const first = play();
    const second = play();
    const texts = (messages: typeof first) => messages.map((m) => m.text);
    const ids = (messages: typeof first) =>
      messages.flatMap((m) => (m.type === "notify" ? [m.id] : []));
    expect(texts(second)).toEqual(texts(first));
    expect(ids(first)).toHaveLength(5);
    expect(ids(first).filter((id) => ids(second).includes(id))).toEqual([]);
  });
});

describe("refusals", () => {
  it("rejects an unrecognised command with a reason", () => {
    const { send } = setup();
    const task = taskOf(send("dance"));
    expect(task.status.state).toBe("TASK_STATE_REJECTED");
    expect(textOfMessage(task.status.message!).length).toBeGreaterThan(0);
  });

  it("rejects a level outside 1-3", () => {
    expect(taskOf(setup().send("start level 4")).status.state).toBe(
      "TASK_STATE_REJECTED",
    );
  });

  it("rejects a second start while a level runs", () => {
    const { send } = setup();
    send("start level 1");
    const task = taskOf(send("start level 2"));
    expect(task.status.state).toBe("TASK_STATE_REJECTED");
    expect(textOfMessage(task.status.message!)).toContain("already");
  });

  it("answers GetTask and CancelTask on an unknown id with -32001", () => {
    const { call } = setup();
    expect(codeOf(call("GetTask", { id: "nope" }))).toBe(A2A_TASK_NOT_FOUND);
    expect(codeOf(call("CancelTask", { id: "nope" }))).toBe(A2A_TASK_NOT_FOUND);
  });

  it("answers CancelTask on a terminal task with -32002", () => {
    const { send, call } = setup();
    const { id } = taskOf(send("start level 1"));
    call("CancelTask", { id });
    expect(codeOf(call("CancelTask", { id }))).toBe(A2A_TASK_NOT_CANCELABLE);
  });

  it("answers an unknown method with -32601", () => {
    expect(codeOf(setup().call("Nope", {}))).toBe(JSONRPC_METHOD_NOT_FOUND);
  });

  it("answers bad params with -32602", () => {
    const { call } = setup();
    expect(codeOf(call("GetTask", {}))).toBe(JSONRPC_INVALID_PARAMS);
    expect(codeOf(call("GetTask"))).toBe(JSONRPC_INVALID_PARAMS);
    expect(codeOf(call("CancelTask", { id: 3 }))).toBe(JSONRPC_INVALID_PARAMS);
    expect(codeOf(call("SendMessage", { message: "x" }))).toBe(
      JSONRPC_INVALID_PARAMS,
    );
    expect(
      codeOf(
        call("SendMessage", {
          message: {
            messageId: "m",
            role: "ROLE_AGENT",
            parts: [{ text: "start level 1" }],
          },
        }),
      ),
    ).toBe(JSONRPC_INVALID_PARAMS);
  });

  it("answers a version other than 1.0 with -32009", () => {
    const { call } = setup();
    expect(codeOf(call("GetTask", { id: "x" }, "0.3"))).toBe(
      A2A_VERSION_NOT_SUPPORTED,
    );
    expect(
      codeOf(
        setup().brain.handleRpc(
          JSON.stringify({ jsonrpc: "2.0", id: 1, method: "GetTask" }),
          undefined,
        ),
      ),
    ).toBe(A2A_VERSION_NOT_SUPPORTED);
  });

  it("answers invalid JSON with -32700 and a bad envelope with -32600", () => {
    const { brain } = setup();
    expect(codeOf(brain.handleRpc("{nope", "1.0"))).toBe(JSONRPC_PARSE_ERROR);
    expect(codeOf(brain.handleRpc("[]", "1.0"))).toBe(-32600);
  });

  it("echoes the request id", () => {
    const { brain } = setup();
    const response = brain.handleRpc(
      JSON.stringify({ jsonrpc: "2.0", id: "abc", method: "Nope" }),
      "1.0",
    );
    expect(response.id).toBe("abc");
  });
});

describe("retention", () => {
  it("keeps the working task reachable while old rejected ones are evicted", () => {
    const { send, call } = setup();
    const { id } = taskOf(send("start level 1"));
    const rejected: string[] = [];
    for (let i = 0; i < 25; i += 1) rejected.push(taskOf(send("dance")).id);

    expect(taskOf(call("GetTask", { id })).status.state).toBe(
      "TASK_STATE_WORKING",
    );
    // 20 kept: the working task and the 19 newest rejected ones.
    expect(codeOf(call("GetTask", { id: rejected[0] }))).toBe(
      A2A_TASK_NOT_FOUND,
    );
    expect(codeOf(call("GetTask", { id: rejected[5] }))).toBe(
      A2A_TASK_NOT_FOUND,
    );
    expect(taskOf(call("GetTask", { id: rejected[6] })).id).toBe(rejected[6]);
    expect(taskOf(call("GetTask", { id: rejected.at(-1) })).id).toBe(
      rejected.at(-1),
    );
    expect(taskOf(call("CancelTask", { id })).status.state).toBe(
      "TASK_STATE_CANCELED",
    );
  });
});

describe("agentCard", () => {
  it("passes parseAgentCard and describes the control plane", () => {
    const card = setup().brain.agentCard("http://127.0.0.1:3003");
    const parsed = parseAgentCard(card);
    expect(parsed.success).toBe(true);
    expect(card.supportedInterfaces).toEqual([
      {
        url: "http://127.0.0.1:3003/a2a",
        protocolBinding: "JSONRPC",
        protocolVersion: "1.0",
      },
    ]);
    expect(card.capabilities.streaming).toBe(false);
    expect(card.defaultInputModes).toEqual(["text/plain"]);
    expect(card.defaultOutputModes).toEqual(["text/plain"]);
    expect(card.skills.map((skill) => skill.id)).toEqual(["play-level"]);
  });
});
