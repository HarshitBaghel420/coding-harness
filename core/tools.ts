import fs from "node:fs";
import path from "node:path";
import { spawn, execSync } from "node:child_process";
import { computeLineDiff } from "./diff.ts";
import { loadSkills } from "./skills.ts";
import type { AgentMode, FileDiff, ToolDefinition } from "./types.ts";

export function isWithin(baseDir: string, targetPath: string): boolean {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  return resolvedTarget === resolvedBase || resolvedTarget.startsWith(resolvedBase + path.sep);
}

export function truncateOutput(text: string, limit = 10000): string {
  if (text.length <= limit) return text;
  return text.slice(0, limit) + `\n... [output truncated at ${limit} chars]`;
}

export function listAllFiles(dir: string, baseDir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__pycache__" || entry.name === ".DS_Store" || entry.name === "node_modules" || entry.name === ".git") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listAllFiles(full, baseDir));
    } else if (entry.isFile()) {
      results.push(path.relative(baseDir, full).replace(/\\/g, "/"));
    }
  }
  return results.sort();
}

function globToRegex(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  let re = "^";
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        if (normalized[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if ("\\^$.|+()[]{}".includes(ch)) {
      re += "\\" + ch;
    } else {
      re += ch;
    }
  }
  re += "$";
  return new RegExp(re);
}

export const ALL_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a text file from the project workspace and return its contents.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path to the file relative to the working directory." },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create a new file or replace an entire file in the project workspace. Creates missing folders.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path to the file to write." },
          content: { type: "string", description: "Complete text content to write into the file." },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description: "Replace one exact occurrence of old_text with new_text in an existing file.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path to the existing file." },
          old_text: { type: "string", description: "Exact existing text to replace (must occur exactly once)." },
          new_text: { type: "string", description: "Replacement text." },
        },
        required: ["path", "old_text", "new_text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "glob",
      description: "Find project files matching a glob pattern such as '**/*.py' or 'skills/*/SKILL.md'.",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Glob pattern relative to the project folder." },
        },
        required: ["pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "grep",
      description: "Search file contents for a text or regular expression pattern and return matching file:line results.",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Text or regex pattern to search for." },
          path: { type: "string", description: "Optional file or directory relative path to restrict search." },
        },
        required: ["pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description: "Run a shell command in the project working directory and return exit code, stdout, and stderr.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command to execute." },
        },
        required: ["command"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "use_skill",
      description: "Load the full instructions and folder path for a skill listed in the system prompt.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Name of the skill to load." },
        },
        required: ["name"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_subagent",
      description: "Delegate a focused search or subtask to an isolated subagent and receive only its final summary.",
      parameters: {
        type: "object",
        properties: {
          task: { type: "string", description: "Complete, self-contained instructions for the subagent." },
        },
        required: ["task"],
      },
    },
  },
];

const READ_ONLY_TOOL_NAMES = new Set(["read_file", "glob", "grep", "use_skill", "run_subagent"]);
const MUTATING_TOOL_NAMES = new Set(["write_file", "edit_file", "run_command"]);

export function getToolsForMode(agentMode: AgentMode, allowSubagent: boolean): ToolDefinition[] {
  return ALL_TOOL_DEFINITIONS.filter((tool) => {
    const name = tool.function.name;
    if (!allowSubagent && name === "run_subagent") return false;
    if (agentMode === "plan" && !READ_ONLY_TOOL_NAMES.has(name)) return false;
    return true;
  });
}

export function requiresPermission(toolName: string): boolean {
  return MUTATING_TOOL_NAMES.has(toolName);
}

export function previewToolDiff(workdir: string, toolName: string, rawArgs: string): FileDiff | undefined {
  let args: Record<string, string>;
  try {
    args = JSON.parse(rawArgs || "{}") as Record<string, string>;
  } catch {
    return undefined;
  }

  if (toolName === "write_file" && args.path && args.content !== undefined) {
    const full = path.resolve(workdir, args.path);
    if (!isWithin(workdir, full)) return undefined;
    const before = fs.existsSync(full) && fs.statSync(full).isFile() ? fs.readFileSync(full, "utf8") : null;
    return computeLineDiff(args.path, before, String(args.content));
  }

  if (toolName === "edit_file" && args.path && args.old_text !== undefined && args.new_text !== undefined) {
    const full = path.resolve(workdir, args.path);
    if (!isWithin(workdir, full) || !fs.existsSync(full) || !fs.statSync(full).isFile()) return undefined;
    const before = fs.readFileSync(full, "utf8");
    const first = before.indexOf(args.old_text);
    if (first === -1 || before.indexOf(args.old_text, first + 1) !== -1) return undefined;
    const after = before.slice(0, first) + args.new_text + before.slice(first + args.old_text.length);
    return computeLineDiff(args.path, before, after);
  }

  return undefined;
}

async function runShellCommand(command: string, cwd: string): Promise<string> {
  const parsedTimeout = Number(process.env.LLM_COMMAND_TIMEOUT || 120);
  const timeoutSec = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? Math.min(parsedTimeout, 600) : 120;

  return new Promise((resolve) => {
    const proc = spawn(command, {
      cwd,
      shell: true,
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const finish = (text: string) => {
      if (settled) return;
      settled = true;
      resolve(text);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform === "win32") {
          // Kill the entire process tree on Windows so an orphaned child
          // (e.g. a shell-spawned python process) cannot keep the pipe open
          // and prevent Node from exiting after the timeout.
          try {
            execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: "ignore" });
          } catch {
            proc.kill("SIGKILL");
          }
        } else if (proc.pid) {
          process.kill(-proc.pid, "SIGKILL");
        }
      } catch {
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
      finish(`Error: command timed out after ${timeoutSec} seconds.\n${truncateOutput(stdout + stderr)}`);
    }, timeoutSec * 1000);

    proc.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < 25000) stdout += chunk.toString("utf8");
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 25000) stderr += chunk.toString("utf8");
    });

    proc.on("error", (err) => {
      clearTimeout(timer);
      finish(`Error running command: ${err.message}`);
    });

    proc.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        finish(`Error: command timed out after ${timeoutSec} seconds.\n${truncateOutput(stdout + stderr)}`);
        return;
      }
      const parts = [`exit code: ${code ?? 0}`];
      if (stdout.trim()) parts.push(`stdout:\n${stdout.trimEnd()}`);
      if (stderr.trim()) parts.push(`stderr:\n${stderr.trimEnd()}`);
      finish(truncateOutput(parts.join("\n")));
    });
  });
}

export interface ToolExecutionResult {
  output: string;
  diff?: FileDiff;
  status: "done" | "error";
}

export async function executeTool(
  workdir: string,
  agentMode: AgentMode,
  name: string,
  rawArgs: string,
  runSubagentFn?: (task: string) => Promise<string>
): Promise<ToolExecutionResult> {
  if (agentMode === "plan" && MUTATING_TOOL_NAMES.has(name)) {
    return {
      output: `Error: tool '${name}' is disabled in Plan mode (read-only). Switch to Build mode to modify files or run commands.`,
      status: "error",
    };
  }

  let args: Record<string, string>;
  try {
    args = JSON.parse(rawArgs || "{}") as Record<string, string>;
  } catch (err) {
    return { output: `Error: invalid JSON arguments: ${(err as Error).message}`, status: "error" };
  }

  if (name === "read_file") {
    const rel = args.path;
    if (!rel) return { output: "Error: missing required argument 'path'.", status: "error" };
    const full = path.resolve(workdir, rel);
    if (!isWithin(workdir, full)) return { output: "Error: path escapes the project directory.", status: "error" };
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      return { output: `Error: file not found: ${rel}`, status: "error" };
    }
    return { output: truncateOutput(fs.readFileSync(full, "utf8")), status: "done" };
  }

  if (name === "write_file") {
    const rel = args.path;
    const content = args.content;
    if (!rel || content === undefined) {
      return { output: "Error: 'path' and 'content' are required.", status: "error" };
    }
    const full = path.resolve(workdir, rel);
    if (!isWithin(workdir, full)) return { output: "Error: path escapes the project directory.", status: "error" };
    const before = fs.existsSync(full) && fs.statSync(full).isFile() ? fs.readFileSync(full, "utf8") : null;
    const after = String(content);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, after, "utf8");
    const diff = computeLineDiff(rel, before, after);
    return {
      output: `Wrote ${Buffer.byteLength(after, "utf8")} bytes to ${rel}`,
      diff,
      status: "done",
    };
  }

  if (name === "edit_file") {
    const rel = args.path;
    const oldText = args.old_text;
    const newText = args.new_text;
    if (!rel || oldText === undefined || newText === undefined) {
      return { output: "Error: 'path', 'old_text', and 'new_text' are required.", status: "error" };
    }
    const full = path.resolve(workdir, rel);
    if (!isWithin(workdir, full)) return { output: "Error: path escapes the project directory.", status: "error" };
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      return { output: `Error: file not found: ${rel}`, status: "error" };
    }
    const before = fs.readFileSync(full, "utf8");
    const first = before.indexOf(oldText);
    if (first === -1) {
      return { output: `Error: old_text not found in ${rel}.`, status: "error" };
    }
    if (before.indexOf(oldText, first + 1) !== -1) {
      return { output: `Error: old_text appears multiple times in ${rel}; provide more surrounding context.`, status: "error" };
    }
    const after = before.slice(0, first) + newText + before.slice(first + oldText.length);
    fs.writeFileSync(full, after, "utf8");
    const diff = computeLineDiff(rel, before, after);
    return {
      output: `Edited ${rel} (+${diff.additions}/-${diff.deletions})`,
      diff,
      status: "done",
    };
  }

  if (name === "glob") {
    const pattern = args.pattern;
    if (!pattern) return { output: "Error: missing required argument 'pattern'.", status: "error" };
    const re = globToRegex(pattern);
    const matches = listAllFiles(workdir, workdir).filter((f) => re.test(f));
    return {
      output: matches.length > 0 ? truncateOutput(matches.join("\n")) : `No files matched pattern: ${pattern}`,
      status: "done",
    };
  }

  if (name === "grep") {
    const pattern = args.pattern;
    if (!pattern) return { output: "Error: missing required argument 'pattern'.", status: "error" };
    let re: RegExp;
    try {
      re = new RegExp(pattern, "i");
    } catch {
      re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    }
    const subPath = args.path ? path.resolve(workdir, args.path) : workdir;
    if (!isWithin(workdir, subPath)) return { output: "Error: path escapes the project directory.", status: "error" };
    if (!fs.existsSync(subPath)) return { output: `Error: path not found: ${args.path}`, status: "error" };

    const targetFiles = fs.statSync(subPath).isFile()
      ? [path.relative(workdir, subPath).replace(/\\/g, "/")]
      : listAllFiles(subPath, workdir);

    const hits: string[] = [];
    for (const rel of targetFiles) {
      const full = path.join(workdir, rel);
      const raw = fs.readFileSync(full, "utf8");
      const lines = raw.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          hits.push(`${rel}:${i + 1}: ${lines[i]}`);
          if (hits.length >= 200) break;
        }
      }
      if (hits.length >= 200) break;
    }
    return {
      output: hits.length > 0 ? truncateOutput(hits.join("\n")) : `No matches found for: ${pattern}`,
      status: "done",
    };
  }

  if (name === "run_command") {
    const cmd = args.command;
    if (!cmd) return { output: "Error: missing required argument 'command'.", status: "error" };
    const out = await runShellCommand(cmd, workdir);
    return { output: out, status: out.startsWith("Error:") ? "error" : "done" };
  }

  if (name === "use_skill") {
    const skillName = args.name;
    if (!skillName) return { output: "Error: missing required argument 'name'.", status: "error" };
    const skills = loadSkills(workdir);
    const found = skills.find((s) => s.name === skillName);
    if (!found) {
      const avail = skills.map((s) => s.name).join(", ") || "none";
      return { output: `Error: unknown skill '${skillName}'. Available skills: ${avail}`, status: "error" };
    }
    return { output: `Skill folder: ${found.folder}\n\n${found.body}`, status: "done" };
  }

  if (name === "run_subagent") {
    const task = args.task;
    if (!task) return { output: "Error: missing required argument 'task'.", status: "error" };
    if (!runSubagentFn) return { output: "Error: subagent runner is unavailable here.", status: "error" };
    const summary = await runSubagentFn(task);
    return { output: truncateOutput(summary), status: "done" };
  }

  return { output: `Error: unknown tool '${name}'.`, status: "error" };
}
