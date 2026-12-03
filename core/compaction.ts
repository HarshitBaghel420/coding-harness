import { callProvider } from "./provider.ts";
import type { ChatMessage, ModelMode } from "./types.ts";

export function estimateTokens(messages: ChatMessage[]): number {
  return Math.ceil(JSON.stringify(messages).length / 4);
}

export function getContextLimit(): number {
  const parsed = Number(process.env.LLM_CONTEXT_LIMIT || 100000);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 100000;
}

export interface CompactionResult {
  messages: ChatMessage[];
  compacted: boolean;
  beforeTokens: number;
  afterTokens: number;
}

export async function compactMessagesIfNeeded(
  messages: ChatMessage[],
  modelMode: ModelMode,
  force = false
): Promise<CompactionResult> {
  const limit = getContextLimit();
  const beforeTokens = estimateTokens(messages);

  if (!force && beforeTokens <= limit) {
    return { messages, compacted: false, beforeTokens, afterTokens: beforeTokens };
  }

  // Must preserve system message (index 0) and newest user message (last user index)
  const systemMsg = messages[0]?.role === "system" ? messages[0] : null;
  const lastUserIdx = messages.map((m) => m.role).lastIndexOf("user");

  if (lastUserIdx <= (systemMsg ? 1 : 0)) {
    return { messages, compacted: false, beforeTokens, afterTokens: beforeTokens };
  }

  const startIdx = systemMsg ? 1 : 0;
  const historyToSummarize = messages.slice(startIdx, lastUserIdx);
  const tailMessages = messages.slice(lastUserIdx);

  if (historyToSummarize.length === 0) {
    return { messages, compacted: false, beforeTokens, afterTokens: beforeTokens };
  }

  let summaryText = "";
  if (modelMode === "mock") {
    const userSnippets = historyToSummarize
      .filter((m) => m.role === "user")
      .map((m) => (m.content || "").slice(0, 80));
    summaryText = `Earlier conversation covered ${historyToSummarize.length} messages (${userSnippets.join("; ")}).`;
  } else {
    const res = await callProvider({
      modelMode,
      messages: [
        {
          role: "system",
          content: "Summarize the conversation concisely. Keep key facts, decisions, file paths, and tool findings.",
        },
        {
          role: "user",
          content: JSON.stringify(historyToSummarize),
        },
      ],
    });
    summaryText = res.message.content || "Earlier conversation compacted.";
  }

  const rebuilt: ChatMessage[] = [];
  if (systemMsg) rebuilt.push(systemMsg);
  rebuilt.push({
    role: "user",
    content: `Summary of the earlier conversation:\n${summaryText}`,
  });
  rebuilt.push({
    role: "assistant",
    content: "Understood. I have the summary of our earlier conversation.",
  });
  rebuilt.push(...tailMessages);

  const afterTokens = estimateTokens(rebuilt);
  return { messages: rebuilt, compacted: true, beforeTokens, afterTokens };
}
