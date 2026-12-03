import fs from "node:fs";
import type { ChatMessage, ModelMode, TokenUsage, ToolCall, ToolDefinition } from "./types.ts";

export class LLMError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LLMError";
  }
}

export function loadDotenv(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const idx = line.indexOf("=");
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

export interface ProviderResponse {
  message: ChatMessage;
  usage?: TokenUsage;
}

export interface ProviderOptions {
  modelMode: ModelMode;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  stream?: boolean;
  onDelta?: (textDelta: string) => void;
}

function callMockProvider(
  messages: ChatMessage[],
  tools: ToolDefinition[] | undefined,
  onDelta?: (textDelta: string) => void
): ProviderResponse {
  const lastMsg = messages[messages.length - 1];
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const userText = (lastUser?.content || "").toLowerCase();
  const allowedTools = new Set((tools || []).map((t) => t.function.name));

  const emitReply = (text: string): ProviderResponse => {
    if (onDelta && text) {
      for (let i = 0; i < text.length; i += 16) {
        onDelta(text.slice(i, i + 16));
      }
    }
    return {
      message: { role: "assistant", content: text },
      usage: { prompt_tokens: 140, completion_tokens: Math.max(12, Math.ceil(text.length / 4)), total_tokens: 180 },
    };
  };

  if (lastMsg?.role === "tool") {
    const prevAssistant = [...messages].reverse().find((m) => m.role === "assistant" && m.tool_calls?.length);
    const prevTool = prevAssistant?.tool_calls?.[0]?.function.name;

    if (prevTool === "use_skill" && (lastMsg.content || "").includes("stats.py") && allowedTools.has("run_command")) {
      return {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: `call_mock_${Date.now()}`,
              type: "function",
              function: {
                name: "run_command",
                arguments: JSON.stringify({ command: "python3 skills/project-stats/scripts/stats.py" }),
              },
            },
          ],
        },
        usage: { prompt_tokens: 155, completion_tokens: 26, total_tokens: 181 },
      };
    }

    if (prevTool === "read_file" && userText.includes("fix") && userText.includes("subtract") && allowedTools.has("edit_file")) {
      return {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: `call_mock_${Date.now()}`,
              type: "function",
              function: {
                name: "edit_file",
                arguments: JSON.stringify({
                  path: "calc.py",
                  old_text: "def subtract(a, b):\n    return b - a",
                  new_text: "def subtract(a, b):\n    return a - b",
                }),
              },
            },
          ],
        },
        usage: { prompt_tokens: 165, completion_tokens: 34, total_tokens: 199 },
      };
    }

    return emitReply(
      `[Mock LLM] Tool '${prevTool || "tool"}' completed:\n\n${(lastMsg.content || "").slice(0, 1200)}`
    );
  }

  if (userText.includes("stats") || userText.includes("how big") || userText.includes("count files")) {
    if (allowedTools.has("use_skill")) {
      return {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: `call_mock_${Date.now()}`,
              type: "function",
              function: { name: "use_skill", arguments: JSON.stringify({ name: "project-stats" }) },
            },
          ],
        },
        usage: { prompt_tokens: 95, completion_tokens: 18, total_tokens: 113 },
      };
    }
  }

  if (userText.includes("glob") || userText.includes("list files")) {
    if (allowedTools.has("glob")) {
      return {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: `call_mock_${Date.now()}`,
              type: "function",
              function: { name: "glob", arguments: JSON.stringify({ pattern: "**/*.py" }) },
            },
          ],
        },
        usage: { prompt_tokens: 75, completion_tokens: 16, total_tokens: 91 },
      };
    }
  }

  if (userText.includes("grep") || userText.includes("search")) {
    if (allowedTools.has("grep")) {
      return {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: `call_mock_${Date.now()}`,
              type: "function",
              function: { name: "grep", arguments: JSON.stringify({ pattern: "def " }) },
            },
          ],
        },
        usage: { prompt_tokens: 80, completion_tokens: 16, total_tokens: 96 },
      };
    }
  }

  if (userText.includes("fix") && userText.includes("subtract")) {
    if (allowedTools.has("edit_file") && !allowedTools.has("read_file")) {
      // unreachable normally
    } else if (allowedTools.has("read_file")) {
      return {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: `call_mock_${Date.now()}`,
              type: "function",
              function: { name: "read_file", arguments: JSON.stringify({ path: "calc.py" }) },
            },
          ],
        },
        usage: { prompt_tokens: 82, completion_tokens: 18, total_tokens: 100 },
      };
    }
  }

  if (userText.includes("read") || userText.includes("calc.py") || userText.includes("utils.py") || userText.includes("inspect")) {
    const targetFile = userText.includes("utils.py")
      ? "utils.py"
      : userText.includes("readme")
        ? "README.md"
        : "calc.py";
    if (allowedTools.has("read_file")) {
      return {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: `call_mock_${Date.now()}`,
              type: "function",
              function: { name: "read_file", arguments: JSON.stringify({ path: targetFile }) },
            },
          ],
        },
        usage: { prompt_tokens: 80, completion_tokens: 16, total_tokens: 96 },
      };
    }
  }

  if (userText.includes("write") || userText.includes("create")) {
    if (!allowedTools.has("write_file")) {
      return emitReply(
        "[Mock LLM - Plan Mode] Plan mode is read-only. Switch to Build mode if you want me to write files."
      );
    }
    return {
      message: {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: `call_mock_${Date.now()}`,
            type: "function",
            function: {
              name: "write_file",
              arguments: JSON.stringify({
                path: "notes.txt",
                content: "Created by the OpenCode-inspired Coding Harness.\n",
              }),
            },
          },
        ],
      },
      usage: { prompt_tokens: 85, completion_tokens: 22, total_tokens: 107 },
    };
  }

  if (userText.includes("test") || userText.includes("run")) {
    if (!allowedTools.has("run_command")) {
      return emitReply(
        "[Mock LLM - Plan Mode] Shell execution is disabled in Plan mode. Switch to Build mode to run commands."
      );
    }
    return {
      message: {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: `call_mock_${Date.now()}`,
            type: "function",
            function: {
              name: "run_command",
              arguments: JSON.stringify({ command: "python3 -m unittest discover -s ." }),
            },
          },
        ],
      },
      usage: { prompt_tokens: 90, completion_tokens: 20, total_tokens: 110 },
    };
  }

  const userTurns = messages.filter((m) => m.role === "user").length;
  return emitReply(
    `[Mock LLM] Turn #${userTurns} received. Try "Inspect calc.py", "Fix subtraction bug", "Search def", "List files (glob)", "Project stats", or "Run tests".`
  );
}

async function parseSSEStream(
  response: Response,
  onDelta?: (textDelta: string) => void
): Promise<ProviderResponse> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new LLMError("Streaming response body is empty.");
  }

  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let content = "";
  let usage: TokenUsage | undefined;
  const toolMap = new Map<number, ToolCall>();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIndex = buffer.indexOf("\n\n");
    while (sepIndex !== -1) {
      const frame = buffer.slice(0, sepIndex);
      buffer = buffer.slice(sepIndex + 2);
      for (const rawLine of frame.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{
              delta?: {
                content?: string;
                tool_calls?: Array<{
                  index?: number;
                  id?: string;
                  type?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
            usage?: TokenUsage;
          };
          if (parsed.usage) usage = parsed.usage;
          const delta = parsed.choices?.[0]?.delta;
          if (delta?.content) {
            content += delta.content;
            onDelta?.(delta.content);
          }
          if (delta?.tool_calls) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              const existing = toolMap.get(idx) || {
                id: tc.id || `call_${idx}`,
                type: "function" as const,
                function: { name: "", arguments: "" },
              };
              if (tc.id) existing.id = tc.id;
              if (tc.function?.name) existing.function.name += tc.function.name;
              if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
              toolMap.set(idx, existing);
            }
          }
        } catch {
          // Ignore malformed partial SSE chunks
        }
      }
      sepIndex = buffer.indexOf("\n\n");
    }
  }

  const toolCalls = Array.from(toolMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => tc);

  const message: ChatMessage = {
    role: "assistant",
    content: content || (toolCalls.length > 0 ? null : ""),
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
  };
  return { message, usage };
}

export async function callProvider(opts: ProviderOptions): Promise<ProviderResponse> {
  if (opts.modelMode === "mock") {
    return callMockProvider(opts.messages, opts.tools, opts.onDelta);
  }

  const baseUrl = (process.env.LLM_BASE_URL || "").replace(/\/+$/, "");
  const apiKey = process.env.LLM_API_KEY || "";
  const model = process.env.LLM_MODEL || "";

  if (!baseUrl || !model) {
    throw new LLMError("Please set LLM_BASE_URL and LLM_MODEL (see .env.example).");
  }

  const url = `${baseUrl}/chat/completions`;
  const body: Record<string, unknown> = {
    model,
    messages: opts.messages,
  };
  if (opts.tools && opts.tools.length > 0) {
    body.tools = opts.tools;
  }
  if (opts.stream) {
    body.stream = true;
  }

  const maxAttempts = Math.max(1, Math.min(3, Number(process.env.LLM_MAX_ATTEMPTS) || 1));
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      });
    } catch (err) {
      const cause = (err as { cause?: { code?: string; message?: string } }).cause;
      const detail = cause?.code || cause?.message || (err as Error).message;
      throw new LLMError(`Could not reach the server: ${detail}`);
    }

    if (response.status === 429 && attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }

    if (!response.ok) {
      const text = await response.text();
      throw new LLMError(`API error ${response.status}: ${text.slice(0, 500)}`);
    }

    const contentType = response.headers.get("content-type") || "";
    if (opts.stream && contentType.includes("text/event-stream")) {
      return await parseSSEStream(response, opts.onDelta);
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: ChatMessage }>;
      usage?: TokenUsage;
    };
    const msg = data.choices?.[0]?.message;
    if (!msg) {
      throw new LLMError("API returned an empty choices array.");
    }

    if (opts.onDelta && msg.content) {
      opts.onDelta(msg.content);
    }

    return {
      message: {
        role: "assistant",
        content: msg.content ?? null,
        ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}),
      },
      usage: data.usage,
    };
  }

  throw new LLMError("API error 429: rate limit exceeded after retries.");
}
