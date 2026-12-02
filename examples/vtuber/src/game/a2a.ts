// The control plane between the show and the mock game: a hand-written subset
// of A2A v1.0 over JSON-RPC. It is A2A-shaped, not conformant (no streaming).
// This module imports nothing so the browser bundle and the Node process can
// both load it as is.

export const A2A_VERSION = "1.0";
export const A2A_AGENT_CARD_PATH = "/.well-known/agent-card.json";
export const A2A_RPC_PATH = "/a2a";

export const A2A_METHOD_SEND_MESSAGE = "SendMessage";
export const A2A_METHOD_GET_TASK = "GetTask";
export const A2A_METHOD_CANCEL_TASK = "CancelTask";

export const JSONRPC_PARSE_ERROR = -32700;
export const JSONRPC_INVALID_REQUEST = -32600;
export const JSONRPC_METHOD_NOT_FOUND = -32601;
export const JSONRPC_INVALID_PARAMS = -32602;
export const A2A_TASK_NOT_FOUND = -32001;
export const A2A_TASK_NOT_CANCELABLE = -32002;
export const A2A_VERSION_NOT_SUPPORTED = -32009;

// Only the states the mock emits, so every task a client accepts is one the
// panel can resolve.
const TASK_STATES = [
  "TASK_STATE_WORKING",
  "TASK_STATE_COMPLETED",
  "TASK_STATE_CANCELED",
  "TASK_STATE_REJECTED",
] as const;

export type A2ATaskState = (typeof TASK_STATES)[number];

const TERMINAL_STATES: readonly A2ATaskState[] = [
  "TASK_STATE_COMPLETED",
  "TASK_STATE_CANCELED",
  "TASK_STATE_REJECTED",
];

export interface A2APart {
  text?: string;
  data?: unknown;
}

// A data part rides in one RPC body and one task, so its size is bounded.
const MAX_DATA_PART_CHARS = 1_024;

export interface A2AMessage {
  messageId: string;
  role: "ROLE_USER" | "ROLE_AGENT";
  parts: A2APart[];
  contextId?: string;
  taskId?: string;
}

export interface A2AArtifact {
  artifactId: string;
  name?: string;
  parts: A2APart[];
}

export interface A2ATask {
  id: string;
  contextId: string;
  status: {
    state: A2ATaskState;
    message?: A2AMessage;
    timestamp?: string;
  };
  artifacts?: A2AArtifact[];
}

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

export type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: JsonRpcId; result: unknown }
  | {
      jsonrpc: "2.0";
      id: JsonRpcId;
      error: { code: number; message: string };
    };

export interface AgentInterface {
  url: string;
  protocolBinding: string;
  protocolVersion: string;
}

export interface AgentSkill {
  id: string;
  name: string;
  description: string;
  tags: string[];
}

export interface AgentCard {
  name: string;
  description: string;
  version: string;
  supportedInterfaces: AgentInterface[];
  capabilities: { streaming?: boolean; pushNotifications?: boolean };
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: AgentSkill[];
}

export type RpcRequestResult =
  | { success: true; request: JsonRpcRequest }
  | { success: false; reason: string };

export type TaskResult =
  | { success: true; task: A2ATask }
  | { success: false; reason: string };

export type AgentCardResult =
  | { success: true; card: AgentCard }
  | { success: false; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

export function isTerminalTaskState(state: A2ATaskState): boolean {
  return TERMINAL_STATES.includes(state);
}

/** Joins the text parts of a message; parts without text are ignored. */
export function textOfMessage(message: A2AMessage): string {
  return message.parts
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .filter((text) => text.length > 0)
    .join("\n");
}

/** The data parts of a message, in order. */
export function dataOfMessage(message: A2AMessage): unknown[] {
  return message.parts
    .filter((part) => part.data !== undefined)
    .map((part) => part.data);
}

export function rpcResult(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

export function rpcError(
  id: JsonRpcId,
  code: number,
  message: string,
): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/** Validates the JSON-RPC envelope only; the method and params are the handler's to judge. */
export function parseRpcRequest(raw: unknown): RpcRequestResult {
  if (!isRecord(raw))
    return { success: false, reason: "request is not an object" };
  if (raw.jsonrpc !== "2.0") {
    return { success: false, reason: 'jsonrpc must be "2.0"' };
  }
  if (typeof raw.method !== "string" || raw.method.length === 0) {
    return { success: false, reason: "method must be a non-empty string" };
  }
  if (raw.params !== undefined && !isRecord(raw.params)) {
    return { success: false, reason: "params must be an object" };
  }
  const id = raw.id === undefined ? null : raw.id;
  if (id !== null && typeof id !== "string" && typeof id !== "number") {
    return { success: false, reason: "id must be a string, number, or null" };
  }
  const request: JsonRpcRequest = { jsonrpc: "2.0", id, method: raw.method };
  if (raw.params !== undefined) request.params = raw.params;
  return { success: true, request };
}

function parseParts(value: unknown): A2APart[] | null {
  if (!Array.isArray(value)) return null;
  const parts: A2APart[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    if (item.text !== undefined && typeof item.text !== "string") return null;
    const part: A2APart = {};
    if (typeof item.text === "string") part.text = item.text;
    if (item.data !== undefined) {
      if (JSON.stringify(item.data).length > MAX_DATA_PART_CHARS) return null;
      part.data = item.data;
    }
    parts.push(part);
  }
  return parts;
}

/** Validates a message; null when it is malformed. */
export function parseMessage(value: unknown): A2AMessage | null {
  if (!isRecord(value)) return null;
  if (typeof value.messageId !== "string") return null;
  if (value.role !== "ROLE_USER" && value.role !== "ROLE_AGENT") return null;
  const parts = parseParts(value.parts);
  if (!parts) return null;
  const message: A2AMessage = {
    messageId: value.messageId,
    role: value.role,
    parts,
  };
  if (typeof value.contextId === "string") message.contextId = value.contextId;
  if (typeof value.taskId === "string") message.taskId = value.taskId;
  return message;
}

/** Validates a task as a client receives it. */
export function parseTask(raw: unknown): TaskResult {
  if (!isRecord(raw))
    return { success: false, reason: "task is not an object" };
  if (typeof raw.id !== "string" || raw.id.length === 0) {
    return { success: false, reason: "task id must be a non-empty string" };
  }
  if (typeof raw.contextId !== "string") {
    return { success: false, reason: "task contextId must be a string" };
  }
  if (!isRecord(raw.status)) {
    return { success: false, reason: "task status must be an object" };
  }
  const state = raw.status.state;
  if (!TASK_STATES.includes(state as A2ATaskState)) {
    return { success: false, reason: "task state is unknown" };
  }
  const task: A2ATask = {
    id: raw.id,
    contextId: raw.contextId,
    status: { state: state as A2ATaskState },
  };
  if (raw.status.message !== undefined) {
    const message = parseMessage(raw.status.message);
    if (!message) {
      return { success: false, reason: "task status message is malformed" };
    }
    task.status.message = message;
  }
  if (typeof raw.status.timestamp === "string") {
    task.status.timestamp = raw.status.timestamp;
  }
  if (raw.artifacts !== undefined) {
    if (!Array.isArray(raw.artifacts)) {
      return { success: false, reason: "task artifacts must be an array" };
    }
    const artifacts: A2AArtifact[] = [];
    for (const item of raw.artifacts) {
      const parts = isRecord(item) ? parseParts(item.parts) : null;
      if (!isRecord(item) || typeof item.artifactId !== "string" || !parts) {
        return { success: false, reason: "task artifact is malformed" };
      }
      const artifact: A2AArtifact = { artifactId: item.artifactId, parts };
      if (typeof item.name === "string") artifact.name = item.name;
      artifacts.push(artifact);
    }
    task.artifacts = artifacts;
  }
  return { success: true, task };
}

/** Validates an Agent Card: the eight required fields and a JSONRPC interface at version 1.0. */
export function parseAgentCard(raw: unknown): AgentCardResult {
  if (!isRecord(raw))
    return { success: false, reason: "card is not an object" };
  if (typeof raw.name !== "string") {
    return { success: false, reason: "card name must be a string" };
  }
  if (typeof raw.description !== "string") {
    return { success: false, reason: "card description must be a string" };
  }
  if (typeof raw.version !== "string") {
    return { success: false, reason: "card version must be a string" };
  }
  if (!Array.isArray(raw.supportedInterfaces)) {
    return {
      success: false,
      reason: "card supportedInterfaces must be an array",
    };
  }
  const supportedInterfaces: AgentInterface[] = [];
  for (const item of raw.supportedInterfaces) {
    if (
      isRecord(item) &&
      typeof item.url === "string" &&
      typeof item.protocolBinding === "string" &&
      typeof item.protocolVersion === "string"
    ) {
      supportedInterfaces.push({
        url: item.url,
        protocolBinding: item.protocolBinding,
        protocolVersion: item.protocolVersion,
      });
    }
  }
  if (
    !supportedInterfaces.some(
      (item) =>
        item.protocolBinding === "JSONRPC" &&
        item.protocolVersion === A2A_VERSION,
    )
  ) {
    return {
      success: false,
      reason: `card has no JSONRPC interface at version ${A2A_VERSION}`,
    };
  }
  if (!isRecord(raw.capabilities)) {
    return { success: false, reason: "card capabilities must be an object" };
  }
  if (!isStringArray(raw.defaultInputModes)) {
    return { success: false, reason: "card defaultInputModes must be strings" };
  }
  if (!isStringArray(raw.defaultOutputModes)) {
    return {
      success: false,
      reason: "card defaultOutputModes must be strings",
    };
  }
  if (!Array.isArray(raw.skills)) {
    return { success: false, reason: "card skills must be an array" };
  }
  const skills: AgentSkill[] = [];
  for (const item of raw.skills) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.description !== "string" ||
      !isStringArray(item.tags)
    ) {
      return { success: false, reason: "card skill is malformed" };
    }
    skills.push({
      id: item.id,
      name: item.name,
      description: item.description,
      tags: item.tags,
    });
  }
  const capabilities: AgentCard["capabilities"] = {};
  if (typeof raw.capabilities.streaming === "boolean") {
    capabilities.streaming = raw.capabilities.streaming;
  }
  if (typeof raw.capabilities.pushNotifications === "boolean") {
    capabilities.pushNotifications = raw.capabilities.pushNotifications;
  }
  return {
    success: true,
    card: {
      name: raw.name,
      description: raw.description,
      version: raw.version,
      supportedInterfaces,
      capabilities,
      defaultInputModes: raw.defaultInputModes,
      defaultOutputModes: raw.defaultOutputModes,
      skills,
    },
  };
}
