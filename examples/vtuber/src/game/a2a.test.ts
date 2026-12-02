import { describe, expect, it } from "vitest";
import {
  A2A_AGENT_CARD_PATH,
  A2A_METHOD_CANCEL_TASK,
  A2A_METHOD_GET_TASK,
  A2A_METHOD_SEND_MESSAGE,
  A2A_RPC_PATH,
  A2A_VERSION,
  dataOfMessage,
  isTerminalTaskState,
  parseAgentCard,
  parseMessage,
  parseRpcRequest,
  parseTask,
  rpcError,
  rpcResult,
  textOfMessage,
  type A2AMessage,
  type A2ATaskState,
} from "./a2a";
import {
  parsePlayStyle,
  PLAY_STYLE_MAX_DIGEST,
  type PlayStyle,
} from "./play-style";

describe("A2A constants", () => {
  it("pins the v1.0 version, paths, and method names", () => {
    expect(A2A_VERSION).toBe("1.0");
    expect(A2A_AGENT_CARD_PATH).toBe("/.well-known/agent-card.json");
    expect(A2A_RPC_PATH).toBe("/a2a");
    expect([
      A2A_METHOD_SEND_MESSAGE,
      A2A_METHOD_GET_TASK,
      A2A_METHOD_CANCEL_TASK,
    ]).toEqual(["SendMessage", "GetTask", "CancelTask"]);
  });
});

describe("parseRpcRequest", () => {
  it.each([
    [
      A2A_METHOD_SEND_MESSAGE,
      {
        message: {
          messageId: "m1",
          role: "ROLE_USER",
          parts: [{ text: "start board beginner" }],
        },
      },
    ],
    [A2A_METHOD_GET_TASK, { id: "t1" }],
    [A2A_METHOD_CANCEL_TASK, { id: "t1" }],
  ])("parses a valid %s request", (method, params) => {
    const result = parseRpcRequest({ jsonrpc: "2.0", id: 7, method, params });
    expect(result).toEqual({
      success: true,
      request: { jsonrpc: "2.0", id: 7, method, params },
    });
  });

  it("accepts a request without params and treats a missing id as null", () => {
    expect(parseRpcRequest({ jsonrpc: "2.0", method: "GetTask" })).toEqual({
      success: true,
      request: { jsonrpc: "2.0", id: null, method: "GetTask" },
    });
  });

  it.each([
    ["a non-object", "nope"],
    ["an array", []],
    ["null", null],
    ["a wrong jsonrpc", { jsonrpc: "1.0", id: 1, method: "GetTask" }],
    ["a missing method", { jsonrpc: "2.0", id: 1 }],
    ["an empty method", { jsonrpc: "2.0", id: 1, method: "" }],
    [
      "a non-object params",
      { jsonrpc: "2.0", id: 1, method: "GetTask", params: "x" },
    ],
    [
      "an array params",
      { jsonrpc: "2.0", id: 1, method: "GetTask", params: [] },
    ],
    ["an object id", { jsonrpc: "2.0", id: {}, method: "GetTask" }],
  ])("rejects %s", (_name, raw) => {
    const result = parseRpcRequest(raw);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.reason).not.toBe("");
  });
});

const message: A2AMessage = {
  messageId: "m1",
  role: "ROLE_AGENT",
  parts: [{ text: "Beat 3 of 8" }],
};

const task = {
  id: "task-1",
  contextId: "ctx-1",
  status: { state: "TASK_STATE_WORKING" },
};

describe("parseTask", () => {
  it("parses a task with only the required fields", () => {
    expect(parseTask(task)).toEqual({ success: true, task });
  });

  it("parses a task with a status message and artifacts", () => {
    const full = {
      ...task,
      status: { state: "TASK_STATE_COMPLETED", message, timestamp: "t" },
      artifacts: [
        { artifactId: "a1", name: "result", parts: [{ text: "Cleared" }] },
      ],
    };
    expect(parseTask(full)).toEqual({ success: true, task: full });
  });

  it("rejects an unknown task state", () => {
    const result = parseTask({ ...task, status: { state: "WORKING" } });
    expect(result.success).toBe(false);
  });

  it.each([
    "TASK_STATE_SUBMITTED",
    "TASK_STATE_FAILED",
    "TASK_STATE_INPUT_REQUIRED",
    "TASK_STATE_AUTH_REQUIRED",
  ])("rejects %s, which the mock never emits", (state) => {
    expect(parseTask({ ...task, status: { state } }).success).toBe(false);
  });

  it("rejects a missing id", () => {
    const { id: _id, ...rest } = task;
    expect(parseTask(rest).success).toBe(false);
  });

  it("rejects a malformed message or artifact", () => {
    expect(
      parseTask({
        ...task,
        status: { state: "TASK_STATE_WORKING", message: { role: "x" } },
      }).success,
    ).toBe(false);
    expect(parseTask({ ...task, artifacts: [{ parts: [] }] }).success).toBe(
      false,
    );
  });

  it("rejects a non-object", () => {
    expect(parseTask("x").success).toBe(false);
  });
});

const card = {
  name: "Test game",
  description: "A game for tests",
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
  skills: [
    {
      id: "play-level",
      name: "Play a level",
      description: "Plays one level",
      tags: ["game"],
    },
  ],
};

describe("parseAgentCard", () => {
  it("parses a well-formed card", () => {
    expect(parseAgentCard(card)).toEqual({ success: true, card });
  });

  it("rejects a card without a JSONRPC interface at version 1.0", () => {
    const other = (protocolBinding: string, protocolVersion: string) => ({
      ...card,
      supportedInterfaces: [
        { url: "http://x/a2a", protocolBinding, protocolVersion },
      ],
    });
    expect(parseAgentCard(other("GRPC", "1.0")).success).toBe(false);
    expect(parseAgentCard(other("JSONRPC", "0.3")).success).toBe(false);
  });

  it.each([
    "name",
    "description",
    "version",
    "supportedInterfaces",
    "capabilities",
    "defaultInputModes",
    "defaultOutputModes",
    "skills",
  ])("rejects a card missing %s", (field) => {
    const partial: Record<string, unknown> = { ...card };
    delete partial[field];
    const result = parseAgentCard(partial);
    expect(result.success).toBe(false);
  });

  it("rejects a non-object", () => {
    expect(parseAgentCard(null).success).toBe(false);
  });
});

describe("isTerminalTaskState", () => {
  it.each<[A2ATaskState, boolean]>([
    ["TASK_STATE_WORKING", false],
    ["TASK_STATE_COMPLETED", true],
    ["TASK_STATE_CANCELED", true],
    ["TASK_STATE_REJECTED", true],
  ])("%s -> %s", (state, expected) => {
    expect(isTerminalTaskState(state)).toBe(expected);
  });
});

describe("textOfMessage", () => {
  it("joins the text parts and ignores the others", () => {
    expect(
      textOfMessage({
        ...message,
        parts: [{ text: "start" }, {}, { text: "level 2" }],
      }),
    ).toBe("start\nlevel 2");
  });
});

describe("data parts", () => {
  const style = { riskMargin: 0.1, flagMines: true };
  const withData: A2AMessage = {
    ...message,
    parts: [{ text: "start board beginner" }, { data: style }],
  };

  it("parses a message with a text part and a data part", () => {
    const parsed = parseMessage(withData);
    expect(parsed).toEqual(withData);
    expect(dataOfMessage(parsed as A2AMessage)).toEqual([style]);
  });

  it("returns the data parts in order and none for a text-only message", () => {
    const two = parseMessage({
      ...message,
      parts: [{ data: 1 }, { text: "x" }, { data: { b: 2 } }],
    });
    expect(dataOfMessage(two as A2AMessage)).toEqual([1, { b: 2 }]);
    expect(dataOfMessage(message)).toEqual([]);
  });

  it("rejects a data part over 1,024 characters and keeps one at the cap", () => {
    // JSON.stringify of a string adds two quote characters.
    const at = "x".repeat(1_022);
    const over = "x".repeat(1_023);
    expect(parseMessage({ ...message, parts: [{ data: at }] })).not.toBeNull();
    expect(parseMessage({ ...message, parts: [{ data: over }] })).toBeNull();
  });

  it("fits the longest play style", () => {
    const style: PlayStyle = {
      digest: "\u{1F600}".repeat(PLAY_STYLE_MAX_DIGEST),
      riskMargin: 0.1 + 0.02,
      hesitationMs: 2_500,
      flagMines: false,
      opening: "corner",
      skill: "novice",
    };
    expect(parsePlayStyle(style).success).toBe(true);
    expect(
      parseMessage({ ...message, parts: [{ data: style }] }),
    ).not.toBeNull();
  });

  it("leaves textOfMessage ignoring data parts", () => {
    expect(textOfMessage(withData)).toBe("start board beginner");
  });

  it("parses a task whose artifact carries a data part", () => {
    const full = {
      ...task,
      status: { state: "TASK_STATE_COMPLETED" },
      artifacts: [
        { artifactId: "a1", parts: [{ text: "Cleared" }, { data: style }] },
      ],
    };
    expect(parseTask(full)).toEqual({ success: true, task: full });
    expect(
      parseTask({
        ...full,
        artifacts: [{ artifactId: "a1", parts: [{ data: "x".repeat(1_100) }] }],
      }).success,
    ).toBe(false);
  });
});

describe("parseMessage", () => {
  it("parses a message and rejects a malformed one", () => {
    expect(parseMessage(message)).toEqual(message);
    expect(parseMessage({ ...message, role: "ROLE_ROBOT" })).toBeNull();
    expect(parseMessage({ ...message, parts: "x" })).toBeNull();
    expect(parseMessage(null)).toBeNull();
  });
});

describe("rpc builders", () => {
  it("builds a result and an error envelope", () => {
    expect(rpcResult(3, { ok: true })).toEqual({
      jsonrpc: "2.0",
      id: 3,
      result: { ok: true },
    });
    expect(rpcError(null, -32601, "no such method")).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32601, message: "no such method" },
    });
  });
});
