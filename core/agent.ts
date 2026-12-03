import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compactMessagesIfNeeded } from "./compaction.ts";
import { callProvider } from "./provider.ts";
import { loadSkills } from "./skills.ts";
import { executeTool, getToolsForMode, previewToolDiff, requiresPermission } from "./tools.ts";
import type {
  AgentMode,
  ChatMessage,
  FileDiff,
  ModelMode,
  PendingPermission,
  SkillInfo,
  TokenUsage,
  ToolCall,
} from "./types.ts";

export function buildSystemPrompt(
  workdir: string,
  agentMode: AgentMode,
  skills: SkillInfo[],
  isSubagent = false
): string {
  const lines = [
    "You are a helpful coding assistant running inside the user's project directory.",
    `Current working directory: ${workdir}`,
    `Operating system: ${os.platform()}`,
    agentMode === "plan"
      ? "Mode: PLAN (read-only exploration). Inspect files and propose a clear plan; do not attempt edits or shell commands."
      : "Mode: BUILD. Use your tools to inspect, edit, create files, and run commands instead of guessing.",
    "Keep answers clear and concise.",
  ];

  if (isSubagent) {
    lines.push("You are a subagent working on one focused task. Complete it and reply with a concise summary.");
  } else {
    lines.push("For large searches or self-contained subtasks, you may delegate to run_subagent.");
  }

  const agentsPath = path.join(workdir, "AGENTS.md");
  if (fs.existsSync(agentsPath) && fs.statSync(agentsPath).isFile()) {
    const content = fs.readFileSync(agentsPath, "utf8").trim();
    if (content) {
      lines.push("", "Project instructions (from AGENTS.md):", content);
    }
  }

  if (skills.length > 0) {
    lines.push("", "Available skills (call use_skill with the skill name when needed):");
    for (const s of skills) {
      lines.push(`- ${s.name}: ${s.description}`);
    }
  }

  return lines.join("\n");
}

export interface AgentLoopHooks {
  workdir: string;
  agentMode: AgentMode;
  modelMode: ModelMode;
  messages: ChatMessage[];
  stream?: boolean;
  allowSubagent?: boolean;
  maxSteps?: number;
  askPermission: (pending: PendingPermission) => Promise<"allow" | "deny" | "pause">;
  onDelta?: (chunk: string) => void;
  onAssistantMessage?: (msg: ChatMessage, usage?: TokenUsage) => void;
  onToolStart?: (call: ToolCall) => void;
  onToolComplete?: (call: ToolCall, result: string, status: "done" | "error" | "denied", diff?: FileDiff) => void;
  onCompacted?: (beforeTokens: number, afterTokens: number) => void;
}

export interface AgentLoopOutcome {
  status: "completed" | "paused_permission" | "max_steps";
  finalText: string;
  pendingPermission?: PendingPermission;
  pendingCalls?: ToolCall[];
  pendingCallIndex?: number;
}

export async function runAgentLoop(
  hooks: AgentLoopHooks,
  resumeState?: { calls: ToolCall[]; index: number; decision: "allow" | "deny" }
): Promise<AgentLoopOutcome> {
  const maxSteps = hooks.maxSteps ?? 20;
  const allowSubagent = hooks.allowSubagent ?? true;
  const tools = getToolsForMode(hooks.agentMode, allowSubagent);

  const runSubagent = async (task: string): Promise<string> => {
    const skills = loadSkills(hooks.workdir);
    const subMessages: ChatMessage[] = [
      { role: "system", content: buildSystemPrompt(hooks.workdir, hooks.agentMode, skills, true) },
      { role: "user", content: task },
    ];
    const subRes = await runAgentLoop({
      ...hooks,
      messages: subMessages,
      allowSubagent: false,
      stream: false,
      onDelta: undefined,
    });
    return subRes.finalText || "Subagent completed without text output.";
  };

  const processToolCalls = async (
    calls: ToolCall[],
    startIdx: number,
    initialDecision?: "allow" | "deny"
  ): Promise<{ paused?: PendingPermission; pausedIndex?: number }> => {
    for (let i = startIdx; i < calls.length; i++) {
      const tc = calls[i];
      const name = tc.function.name;

      let decision: "allow" | "deny" | "pause" = "allow";
      if (i === startIdx && initialDecision) {
        decision = initialDecision;
      } else if (requiresPermission(name) && hooks.agentMode !== "plan") {
        let parsedArgs: Record<string, string> = {};
        try {
          parsedArgs = JSON.parse(tc.function.arguments || "{}") as Record<string, string>;
        } catch {
          parsedArgs = {};
        }
        const diff = previewToolDiff(hooks.workdir, name, tc.function.arguments);
        const promptText =
          name === "write_file"
            ? `Allow write_file to ${parsedArgs.path || "?"} (${(parsedArgs.content || "").length} chars)?`
            : name === "edit_file"
              ? `Allow edit_file on ${parsedArgs.path || "?"}?`
              : `Allow run_command: ${parsedArgs.command || "?"}`;

        const pending: PendingPermission = {
          callId: tc.id,
          toolName: name,
          args: parsedArgs,
          promptText,
          ...(diff ? { diff } : {}),
        };
        decision = await hooks.askPermission(pending);
        if (decision === "pause") {
          return { paused: pending, pausedIndex: i };
        }
      }

      if (decision === "deny") {
        const deniedMsg = "Denied: the user did not allow this action.";
        hooks.onToolComplete?.(tc, deniedMsg, "denied");
        hooks.messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: deniedMsg,
        });
        continue;
      }

      const res = await executeTool(hooks.workdir, hooks.agentMode, name, tc.function.arguments, runSubagent);
      hooks.onToolComplete?.(tc, res.output, res.status, res.diff);
      hooks.messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: res.output,
      });
    }
    return {};
  };

  if (resumeState) {
    const pausedRes = await processToolCalls(resumeState.calls, resumeState.index, resumeState.decision);
    if (pausedRes.paused) {
      return {
        status: "paused_permission",
        finalText: "",
        pendingPermission: pausedRes.paused,
        pendingCalls: resumeState.calls,
        pendingCallIndex: pausedRes.pausedIndex,
      };
    }
  }

  for (let step = 0; step < maxSteps; step++) {
    const compaction = await compactMessagesIfNeeded(hooks.messages, hooks.modelMode);
    if (compaction.compacted) {
      hooks.messages.splice(0, hooks.messages.length, ...compaction.messages);
      hooks.onCompacted?.(compaction.beforeTokens, compaction.afterTokens);
    }

    const res = await callProvider({
      modelMode: hooks.modelMode,
      messages: hooks.messages,
      tools,
      stream: hooks.stream,
      onDelta: hooks.onDelta,
    });

    const assistantMsg: ChatMessage = {
      role: "assistant",
      content: res.message.content ?? null,
      ...(res.message.tool_calls ? { tool_calls: res.message.tool_calls } : {}),
    };
    hooks.messages.push(assistantMsg);
    hooks.onAssistantMessage?.(assistantMsg, res.usage);

    if (assistantMsg.tool_calls && assistantMsg.tool_calls.length > 0) {
      for (const tc of assistantMsg.tool_calls) {
        hooks.onToolStart?.(tc);
      }
      const pausedRes = await processToolCalls(assistantMsg.tool_calls, 0);
      if (pausedRes.paused) {
        return {
          status: "paused_permission",
          finalText: "",
          pendingPermission: pausedRes.paused,
          pendingCalls: assistantMsg.tool_calls,
          pendingCallIndex: pausedRes.pausedIndex,
        };
      }
      continue;
    }

    return {
      status: "completed",
      finalText: assistantMsg.content || "",
    };
  }

  const stopText = `Stopped after reaching MAX_STEPS (${maxSteps}).`;
  hooks.messages.push({ role: "assistant", content: stopText });
  return { status: "max_steps", finalText: stopText };
}
