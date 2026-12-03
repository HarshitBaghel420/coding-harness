import { providerProfiles, selectProfile } from "./profiles.ts";
import { welcome, terminalInput, snowIntro, continuousSnow } from "./terminal.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSystemPrompt, runAgentLoop } from "../core/agent.ts";
import { compactMessagesIfNeeded, estimateTokens } from "../core/compaction.ts";
import { LLMError, loadDotenv } from "../core/provider.ts";
import { formatSkillMessage, loadSkills } from "../core/skills.ts";
import type { AgentMode, ChatMessage, PendingPermission } from "../core/types.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface StdinReader {
  nextLine: () => Promise<string | null>;
  close: () => void;
}

function createStdinReader(): StdinReader {
  const queue: string[] = [];
  const waiters: Array<(line: string | null) => void> = [];
  let buffer = "";
  let ended = false;
  let started = false;

  const flushWaiters = () => {
    while (waiters.length > 0 && (queue.length > 0 || ended)) {
      const resolve = waiters.shift()!;
      if (queue.length > 0) {
        resolve(queue.shift()!);
      } else {
        resolve(null);
      }
    }
  };

  const onData = (chunk: Buffer | string) => {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let nl = buffer.indexOf("\n");
    while (nl !== -1) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      queue.push(line);
      nl = buffer.indexOf("\n");
    }
    flushWaiters();
  };

  const onEnd = () => {
    if (buffer.length > 0) {
      queue.push(buffer.replace(/\r$/, ""));
      buffer = "";
    }
    ended = true;
    flushWaiters();
  };

  const ensureStarted = () => {
    if (started) return;
    started = true;
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", onData);
    process.stdin.on("end", onEnd);
    process.stdin.on("error", onEnd);
    process.stdin.resume();
  };

  return {
    nextLine: () => {
      ensureStarted();
      if (queue.length > 0) {
        return Promise.resolve(queue.shift()!);
      }
      if (ended) {
        return Promise.resolve(null);
      }
      return new Promise<string | null>((resolve) => {
        waiters.push(resolve);
      });
    },
    close: () => {
      if (!started) return;
      process.stdin.off("data", onData);
      process.stdin.off("end", onEnd);
      process.stdin.off("error", onEnd);
      process.stdin.pause();
    },
  };
}

function parseCliArgs(argv: string[]): { prompt: string | null; yes: boolean; mode: AgentMode } {
  let prompt: string | null = null;
  let yes = false;
  let mode: AgentMode = "build";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--yes" || arg === "-y") {
      yes = true;
    } else if (arg === "--plan") {
      mode = "plan";
    } else if (arg === "-p" && i + 1 < argv.length) {
      prompt = argv[i + 1];
      i++;
    } else if (arg.startsWith("--prompt=")) {
      prompt = arg.slice("--prompt=".length);
    }
  }
  return { prompt, yes, mode };
}

async function main(): Promise<number> {
  loadDotenv(path.join(process.cwd(), ".env"));
  loadDotenv(path.join(__dirname, "..", ".env"));

  const profiles = providerProfiles();
  let providerName = "default";
  const baseUrl = process.env.LLM_BASE_URL || "";
  const model = process.env.LLM_MODEL || "";
  if ((!baseUrl || !model) && process.argv.includes("-p")) {
    process.stderr.write("Error: please set LLM_BASE_URL and LLM_MODEL (see .env.example).\n");
    return 1;
  }

  let { prompt, yes, mode } = parseCliArgs(process.argv.slice(2));
  const workdir = process.cwd();
  const interactive = prompt === null && Boolean(process.stdin.isTTY);
  let approveWrites = process.env.SNOW_AUTO_APPROVE_WRITES === "true" || (interactive && process.env.SNOW_AUTO_APPROVE_WRITES !== "false");
  let stopSnow = () => {};
  const skills = loadSkills(workdir);
  const terminal = interactive ? terminalInput() : null;
  const stdin = terminal || createStdinReader();

  let messages: ChatMessage[] = [
    { role: "system", content: buildSystemPrompt(workdir, mode, skills) },
  ];

  const askPermission = async (pending: PendingPermission): Promise<"allow" | "deny"> => {
    if (yes) return "allow";
    if (approveWrites && (pending.toolName === "write_file" || pending.toolName === "edit_file")) return "allow";
    process.stderr.write(`${pending.promptText} [y/N] `);
    const answer = await stdin.nextLine();
    if (answer === null) return "deny";
    const trimmed = answer.trim().toLowerCase();
    return trimmed === "y" || trimmed === "yes" ? "allow" : "deny";
  };

  const handleTurn = async (rawInput: string): Promise<"continue" | "exit"> => {
    const input = rawInput.trim();
    if (!input) return "continue";

    if (input.startsWith("/")) {
      const spaceIdx = input.indexOf(" ");
      const cmd = (spaceIdx === -1 ? input.slice(1) : input.slice(1, spaceIdx)).trim();
      const argText = spaceIdx === -1 ? "" : input.slice(spaceIdx + 1).trim();

      if (cmd === "provider" || cmd === "model") {
        try {
          if (cmd === "provider" && argText) { selectProfile(profiles, argText); providerName = argText; }
          if (cmd === "model" && argText) { selectProfile(profiles, providerName, argText); profiles[providerName as keyof typeof profiles].model = argText; }
          process.stdout.write(`Provider: ${providerName} | Model: ${process.env.LLM_MODEL || "not configured"}\nProviders: default, nvidia, gemini\n`);
        } catch (error) { process.stderr.write(`${(error as Error).message}\n`); }
        return "continue";
      }
      if (cmd === "approvals") {
        if (argText && argText !== "on" && argText !== "off") {
          process.stdout.write("Usage: /approvals on (ask before writes) or /approvals off (auto-approve writes)\n");
        } else {
          if (argText) approveWrites = argText === "off";
          process.stdout.write(`File write approval: ${approveWrites ? "automatic" : "ask first"}\n`);
        }
        return "continue";
      }
      if (cmd === "exit") {
        return "exit";
      }

      if (cmd === "plan" || cmd === "build") {
        mode = cmd;
        messages[0] = { role: "system", content: buildSystemPrompt(workdir, mode, skills) };
        process.stdout.write(`Mode: ${mode}\n`);
        return "continue";
      }
      if (cmd === "clear" || cmd === "new") {
        messages = [{ role: "system", content: buildSystemPrompt(workdir, mode, skills) }];
        process.stdout.write("History cleared.\n");
        return "continue";
      }

      if (cmd === "help") {
        process.stdout.write("Commands: /approvals on|off, /help, /provider <name>, /model <id>, /plan, /build, /new, /clear, /exit, /tokens, /compact\n");
        if (interactive) process.stdout.write("Ask in plain English to inspect code, make edits, or run commands. File write approvals: /approvals on|off. Shell commands ask permission unless --yes is set.\n");
        if (skills.length > 0) {
          process.stdout.write("Skills:\n");
          for (const s of skills) {
            process.stdout.write(`  /${s.name} - ${s.description}\n`);
          }
        }
        return "continue";
      }

      if (cmd === "tokens") {
        process.stdout.write(`Estimated tokens in history: ${estimateTokens(messages)}\n`);
        return "continue";
      }

      if (cmd === "compact") {
        const res = await compactMessagesIfNeeded(messages, "env", true);
        messages = res.messages;
        process.stdout.write(`Compacted history (${res.beforeTokens} -> ${res.afterTokens} tokens).\n`);
        return "continue";
      }

      const matchedSkill = skills.find((s) => s.name === cmd);
      if (!matchedSkill) {
        process.stdout.write(`Unknown command: /${cmd}\n`);
        return "continue";
      }

      messages.push({ role: "user", content: formatSkillMessage(matchedSkill, argText) });
    } else {
      messages.push({ role: "user", content: input });
    }

    const outcome = await runAgentLoop({
      workdir,
      agentMode: mode,
      modelMode: "env",
      messages,
      stream: false,
      askPermission,
      onAssistantMessage: (_msg, usage) => {
        if (usage && !interactive) {
          process.stderr.write(
            `[tokens: ${usage.prompt_tokens ?? 0} in, ${usage.completion_tokens ?? 0} out]\n`
          );
        }
      },
      onToolStart: (tc) => {
        process.stderr.write(interactive
          ? `  -> ${tc.function.name}\n`
          : `  -> ${tc.function.name}(${tc.function.arguments})\n`);
      },
    });

    if (outcome.finalText) {
      process.stdout.write(outcome.finalText + "\n");
    } else if (outcome.status === "max_steps") {
      process.stdout.write("Stopped: maximum step limit reached.\n");
    }

    return "continue";
  };

  try {
    if (prompt !== null) {
      await handleTurn(prompt);
      return 0;
    }

    if (interactive) {
      await snowIntro(); welcome(workdir, process.env.LLM_MODEL || "Select /provider and /model");
      process.stdout.write(`File writes: ${approveWrites ? "auto-approved" : "ask first"} · /approvals on|off\n`);
      stopSnow = continuousSnow();
    }

    while (true) {
      if (interactive) {
        terminal?.prompt(mode);
      }
      const line = await stdin.nextLine();
      if (line === null) {
        break;
      }
      const action = await handleTurn(line);
      if (action === "exit") {
        break;
      }
    }
    return 0;
  } catch (err) {
    const msg = err instanceof LLMError ? err.message : (err as Error).message || String(err);
    process.stderr.write(`Error: ${msg}\n`);
    return 1;
  } finally {
    stopSnow();
    stdin.close();
  }
}

main().then((code) => {
  process.exitCode = code;
});
