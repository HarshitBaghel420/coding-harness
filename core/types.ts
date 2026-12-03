export type AgentMode = "build" | "plan";
export type ModelMode = "mock" | "env";
export type PermissionDecision = "allow_once" | "always_allow" | "deny";

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface TokenUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

export interface SkillInfo {
  name: string;
  description: string;
  folder: string;
  body: string;
}

export interface DiffLine {
  kind: "context" | "add" | "del";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface FileDiff {
  path: string;
  additions: number;
  deletions: number;
  lines: DiffLine[];
  isNewFile: boolean;
}

export interface PendingPermission {
  callId: string;
  toolName: string;
  args: Record<string, string>;
  promptText: string;
  diff?: FileDiff;
}

export interface SessionPart {
  id: string;
  type: "tool_call" | "tool_result" | "permission" | "diff" | "usage" | "compaction" | "info" | "subagent";
  title: string;
  detail: string;
  toolName?: string;
  status?: "running" | "done" | "denied" | "error";
  diff?: FileDiff;
  timestamp: number;
}

export interface SessionRecord {
  id: string;
  title: string;
  agentMode: AgentMode;
  modelMode: ModelMode;
  createdAt: number;
  updatedAt: number;
  alwaysAllowedTools: string[];
  tokenTotals: {
    prompt: number;
    completion: number;
    total: number;
  };
  messages: ChatMessage[];
  parts: SessionPart[];
  diffs: FileDiff[];
  pendingPermission: PendingPermission | null;
}

export interface BusEvent {
  type:
    | "session.updated"
    | "message.delta"
    | "message.complete"
    | "part.added"
    | "permission.asked"
    | "permission.resolved"
    | "file.diff"
    | "session.compacted"
    | "turn.done"
    | "error";
  sessionId: string;
  payload: Record<string, unknown>;
  timestamp: number;
}

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, { type: string; description: string }>;
      required: string[];
    };
  };
}
