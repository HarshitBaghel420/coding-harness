import express from "express";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildSystemPrompt, runAgentLoop } from "./core/agent.ts";
import { EventBus } from "./core/bus.ts";
import { compactMessagesIfNeeded, estimateTokens } from "./core/compaction.ts";
import { loadDotenv } from "./core/provider.ts";
import { formatSkillMessage, loadSkills } from "./core/skills.ts";
import { SessionStore } from "./core/store.ts";
import { isWithin, listAllFiles } from "./core/tools.ts";
import type {
  AgentMode,
  ModelMode,
  PermissionDecision,
  SessionPart,
  SessionRecord,
  ToolCall,
} from "./core/types.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = __dirname;

// On Windows, `python3.exe` is often a non-functional Microsoft Store stub.
// Use `python` on Windows, `python3` elsewhere (macOS/Linux).
function pythonCmd(): string[] {
  return process.platform === "win32" ? ["python"] : ["python3"];
}

loadDotenv(path.join(ROOT, ".env"));

const DOC_ENTRIES = [
  { id: "readme", title: "Overview (README)", relPath: "README.md", group: "Start Here" },
  { id: "project-setup", title: "CLI & Web UI Setup", relPath: "setup.md", group: "Start Here" },
  { id: "setup", title: "1. Workshop Setup", relPath: "docs/setup.md", group: "Start Here" },
  { id: "primer", title: "2. Primer", relPath: "docs/primer.md", group: "Start Here" },
  { id: "contract", title: "3. Contract", relPath: "docs/contract.md", group: "Start Here" },
  { id: "phase-0", title: "Phase 0: Talk to the LLM", relPath: "docs/phase-0.md", group: "Phases" },
  { id: "phase-1", title: "Phase 1: Tools", relPath: "docs/phase-1.md", group: "Phases" },
  { id: "phase-2", title: "Phase 2: Agent Loop & Chat", relPath: "docs/phase-2.md", group: "Phases" },
  { id: "phase-3", title: "Phase 3: Write, Run & Safety", relPath: "docs/phase-3.md", group: "Phases" },
  { id: "phase-4", title: "Phase 4: Skills", relPath: "docs/phase-4.md", group: "Phases" },
  { id: "phase-5", title: "Phase 5: Stretch Goals", relPath: "docs/phase-5.md", group: "Phases" },
  { id: "glossary", title: "Glossary", relPath: "docs/glossary.md", group: "Reference" },
  { id: "troubleshooting", title: "Troubleshooting", relPath: "docs/troubleshooting.md", group: "Reference" },
];

const ALLOWED_FILE_ROOTS = ["core", "harness", "starter", "examples", "tests"];
const ALLOWED_ROOT_FILES = new Set(["harness.example.json", ".env.example", "README.md", "setup.md", "server.ts"]);

const bus = new EventBus();
const store = new SessionStore(ROOT);

interface PausedExecution {
  calls: ToolCall[];
  index: number;
  autoApprove: boolean;
}

const pausedRuns = new Map<string, PausedExecution>();
const activeRuns = new Set<string>();

function addPart(session: SessionRecord, part: Omit<SessionPart, "id" | "timestamp">): SessionPart {
  const full: SessionPart = {
    ...part,
    id: `prt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: Date.now(),
  };
  session.parts.push(full);
  bus.emit(session.id, "part.added", { part: full });
  return full;
}

function deriveSessionTitle(input: string): string {
  const clean = input.replace(/\s+/g, " ").trim();
  if (!clean) return "New Session";
  return clean.length > 42 ? clean.slice(0, 42) + "..." : clean;
}

async function driveSessionTurn(
  session: SessionRecord,
  autoApprove: boolean,
  resume?: { calls: ToolCall[]; index: number; decision: "allow" | "deny" }
): Promise<void> {
  activeRuns.add(session.id);
  try {
    const outcome = await runAgentLoop(
      {
        workdir: store.workspaceDir,
        agentMode: session.agentMode,
        modelMode: session.modelMode,
        messages: session.messages,
        stream: true,
        allowSubagent: true,
        askPermission: async (pending) => {
          if (autoApprove || session.alwaysAllowedTools.includes(pending.toolName)) {
            return "allow";
          }
          addPart(session, {
            type: "permission",
            title: `Permission asked: ${pending.toolName}`,
            detail: pending.promptText,
            toolName: pending.toolName,
            diff: pending.diff,
          });
          return "pause";
        },
        onDelta: (chunk) => {
          bus.emit(session.id, "message.delta", { delta: chunk });
        },
        onAssistantMessage: (msg, usage) => {
          if (usage) {
            session.tokenTotals.prompt += usage.prompt_tokens ?? 0;
            session.tokenTotals.completion += usage.completion_tokens ?? 0;
            session.tokenTotals.total += usage.total_tokens ?? 0;
            addPart(session, {
              type: "usage",
              title: "Tokens",
              detail: `${usage.prompt_tokens ?? 0} in · ${usage.completion_tokens ?? 0} out`,
            });
          }
          bus.emit(session.id, "message.complete", {
            message: msg,
            tokenTotals: session.tokenTotals,
          });
        },
        onToolStart: (tc) => {
          addPart(session, {
            type: "tool_call",
            title: tc.function.name,
            detail: tc.function.arguments,
            toolName: tc.function.name,
            status: "running",
          });
        },
        onToolComplete: (tc, result, status, diff) => {
          addPart(session, {
            type: diff ? "diff" : "tool_result",
            title: diff ? `Modified ${diff.path}` : `${tc.function.name} (${status})`,
            detail: result.slice(0, 1200),
            toolName: tc.function.name,
            status,
            diff,
          });
          if (diff) {
            const idx = session.diffs.findIndex((d) => d.path === diff.path);
            if (idx >= 0) session.diffs[idx] = diff;
            else session.diffs.push(diff);
            bus.emit(session.id, "file.diff", {
              diff,
              workspaceFiles: store.listWorkspaceFiles(),
            });
          }
        },
        onCompacted: (beforeTokens, afterTokens) => {
          addPart(session, {
            type: "compaction",
            title: "Context compacted",
            detail: `${beforeTokens} -> ${afterTokens} estimated tokens`,
          });
          bus.emit(session.id, "session.compacted", { beforeTokens, afterTokens });
        },
      },
      resume
    );

    if (outcome.status === "paused_permission" && outcome.pendingPermission && outcome.pendingCalls) {
      session.pendingPermission = outcome.pendingPermission;
      pausedRuns.set(session.id, {
        calls: outcome.pendingCalls,
        index: outcome.pendingCallIndex ?? 0,
        autoApprove,
      });
      store.saveSession(session);
      bus.emit(session.id, "permission.asked", {
        pendingPermission: session.pendingPermission,
      });
    } else {
      session.pendingPermission = null;
      pausedRuns.delete(session.id);
      store.saveSession(session);
      bus.emit(session.id, "turn.done", {
        session,
        workspaceFiles: store.listWorkspaceFiles(),
      });
    }
  } catch (err) {
    session.pendingPermission = null;
    pausedRuns.delete(session.id);
    store.saveSession(session);
    bus.emit(session.id, "error", {
      error: (err as Error).message || "Unknown agent error",
    });
  } finally {
    activeRuns.delete(session.id);
  }
}

let testLock: Promise<void> = Promise.resolve();

async function runTestSuite(phase: string, target: string): Promise<{ code: number; output: string }> {
  let release!: () => void;
  const prev = testLock;
  testLock = new Promise((r) => {
    release = r;
  });
  await prev;

  const harnessJsonPath = path.join(ROOT, "harness.json");
  const hadHarnessJson = fs.existsSync(harnessJsonPath);
  const originalHarnessJson = hadHarnessJson ? fs.readFileSync(harnessJsonPath, "utf8") : null;

  try {
    let command: string[] | null = null;
    if (target === "harness-cli") {
      command = ["node", "harness/cli.ts"];
    } else if (target === "starter-js") {
      command = ["node", "starter/javascript/index.js"];
    } else if (target === "starter-py") {
      command = [...pythonCmd(), "starter/python/main.py"];
    } else if (!hadHarnessJson) {
      if (fs.existsSync(path.join(ROOT, "harness", "cli.ts"))) {
        command = ["node", "harness/cli.ts"];
      } else if (fs.existsSync(path.join(ROOT, "harness", "index.js"))) {
        command = ["node", "harness/index.js"];
      } else if (fs.existsSync(path.join(ROOT, "harness", "main.py"))) {
        command = [...pythonCmd(), "harness/main.py"];
      } else {
        command = ["node", "starter/javascript/index.js"];
      }
    }

    if (command) {
      fs.writeFileSync(harnessJsonPath, JSON.stringify({ command }, null, 2), "utf8");
    }

    return await new Promise((resolve) => {
      const [pyCmd] = pythonCmd();
      const proc = spawn(pyCmd, ["tests/run.py", phase], {
        cwd: ROOT,
        env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
      });
      let out = "";
      const timer = setTimeout(() => {
        proc.kill("SIGKILL");
        out += "\n[Test runner timed out after 90s]";
      }, 90000);

      proc.stdout.on("data", (d: Buffer) => {
        out += d.toString("utf8");
      });
      proc.stderr.on("data", (d: Buffer) => {
        out += d.toString("utf8");
      });
      proc.on("error", (err) => {
        clearTimeout(timer);
        resolve({ code: 1, output: `Could not launch python tests/run.py: ${err.message}` });
      });
      proc.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? 1, output: out });
      });
    });
  } finally {
    if (hadHarnessJson && originalHarnessJson !== null) {
      fs.writeFileSync(harnessJsonPath, originalHarnessJson, "utf8");
    } else if (!hadHarnessJson && fs.existsSync(harnessJsonPath)) {
      fs.unlinkSync(harnessJsonPath);
    }
    release();
  }
}

async function startServer(): Promise<void> {
  const PORT = Number(process.env.PORT || 3000);
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  store.ensureDefaultSession();

  app.get("/api/docs", (_req, res) => {
    res.json({ docs: DOC_ENTRIES });
  });

  app.get("/api/docs/:id", (req, res) => {
    const entry = DOC_ENTRIES.find((d) => d.id === req.params.id);
    if (!entry) {
      res.status(404).json({ error: "Document not found" });
      return;
    }
    const full = path.join(ROOT, entry.relPath);
    if (!fs.existsSync(full)) {
      res.status(404).json({ error: "File missing on disk" });
      return;
    }
    res.json({ ...entry, content: fs.readFileSync(full, "utf8") });
  });

  app.get("/api/repo-files", (_req, res) => {
    const files: string[] = [];
    for (const rootFile of ALLOWED_ROOT_FILES) {
      if (fs.existsSync(path.join(ROOT, rootFile))) files.push(rootFile);
    }
    for (const dir of ALLOWED_FILE_ROOTS) {
      for (const rel of listAllFiles(path.join(ROOT, dir), ROOT)) {
        files.push(rel);
      }
    }
    res.json({ files });
  });

  app.get("/api/repo-file", (req, res) => {
    const rel = String(req.query.path || "");
    if (!rel) {
      res.status(400).json({ error: "Missing path query parameter" });
      return;
    }
    const topDir = rel.split("/")[0];
    if (!ALLOWED_ROOT_FILES.has(rel) && !ALLOWED_FILE_ROOTS.includes(topDir)) {
      res.status(403).json({ error: "File access restricted to workshop files" });
      return;
    }
    const full = path.resolve(ROOT, rel);
    if (!isWithin(ROOT, full) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.status(404).json({ error: "File not found" });
      return;
    }
    res.json({ path: rel, content: fs.readFileSync(full, "utf8") });
  });

  app.get("/api/sessions", (_req, res) => {
    const envConfigured = Boolean(process.env.LLM_BASE_URL && process.env.LLM_MODEL);
    const sessions = store.listSessions().map((s) => ({
      id: s.id,
      title: s.title,
      agentMode: s.agentMode,
      modelMode: s.modelMode,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      messageCount: s.messages.filter((m) => m.role !== "system").length,
      diffCount: s.diffs.length,
    }));
    res.json({
      envConfigured,
      model: process.env.LLM_MODEL || null,
      sessions,
      workspaceFiles: store.listWorkspaceFiles(),
      skills: loadSkills(store.workspaceDir).map((sk) => ({ name: sk.name, description: sk.description })),
    });
  });

  app.post("/api/sessions", (req, res) => {
    const agentMode: AgentMode = req.body?.agentMode === "plan" ? "plan" : "build";
    const modelMode: ModelMode | undefined =
      req.body?.modelMode === "env" ? "env" : req.body?.modelMode === "mock" ? "mock" : undefined;
    const session = store.createSession({
      title: typeof req.body?.title === "string" ? req.body.title : undefined,
      agentMode,
      modelMode,
    });
    res.status(201).json({ session });
  });

  app.get("/api/sessions/:id", (req, res) => {
    const session = store.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    res.json({
      session,
      estimatedTokens: estimateTokens(session.messages),
      workspaceFiles: store.listWorkspaceFiles(),
    });
  });

  app.patch("/api/sessions/:id", (req, res) => {
    const session = store.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    if (req.body?.agentMode === "build" || req.body?.agentMode === "plan") {
      session.agentMode = req.body.agentMode;
      const skills = loadSkills(store.workspaceDir);
      if (session.messages[0]?.role === "system") {
        session.messages[0].content = buildSystemPrompt(store.workspaceDir, session.agentMode, skills);
      }
    }
    if (req.body?.modelMode === "mock" || req.body?.modelMode === "env") {
      session.modelMode = req.body.modelMode;
    }
    if (typeof req.body?.title === "string" && req.body.title.trim()) {
      session.title = req.body.title.trim();
    }
    store.saveSession(session);
    bus.emit(session.id, "session.updated", { session });
    res.json({ session });
  });

  app.delete("/api/sessions/:id", (req, res) => {
    pausedRuns.delete(req.params.id);
    store.deleteSession(req.params.id);
    const fallback = store.ensureDefaultSession();
    res.json({ deleted: req.params.id, activeSessionId: fallback.id });
  });

  app.get("/api/sessions/:id/events", (req, res) => {
    const sessionId = req.params.id;
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();

    res.write(`event: connected\ndata: ${JSON.stringify({ sessionId })}\n\n`);

    const unsubscribe = bus.subscribe(sessionId, (event) => {
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    });

    const keepalive = setInterval(() => {
      res.write(": keepalive\n\n");
    }, 20000);

    req.on("close", () => {
      clearInterval(keepalive);
      unsubscribe();
    });
  });

  app.post("/api/sessions/:id/clear", (req, res) => {
    const session = store.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    const skills = loadSkills(store.workspaceDir);
    session.messages = [{ role: "system", content: buildSystemPrompt(store.workspaceDir, session.agentMode, skills) }];
    session.parts = [];
    session.diffs = [];
    session.pendingPermission = null;
    session.tokenTotals = { prompt: 0, completion: 0, total: 0 };
    pausedRuns.delete(session.id);
    store.saveSession(session);
    bus.emit(session.id, "session.updated", { session });
    res.json({ session });
  });

  app.post("/api/sessions/:id/message", async (req, res) => {
    const session = store.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    if (activeRuns.has(session.id)) {
      res.status(409).json({ error: "Session already has an active turn running." });
      return;
    }
    if (session.pendingPermission) {
      res.status(409).json({ error: "Resolve the pending permission request first." });
      return;
    }

    const input = typeof req.body?.input === "string" ? req.body.input.trim() : "";
    const autoApprove = Boolean(req.body?.autoApprove);
    if (!input) {
      res.status(400).json({ error: "Prompt input is required." });
      return;
    }

    const skills = loadSkills(store.workspaceDir);
    if (session.messages.filter((m) => m.role === "user").length === 0) {
      session.title = deriveSessionTitle(input);
    }

    if (input.startsWith("/")) {
      const spaceIdx = input.indexOf(" ");
      const cmd = (spaceIdx === -1 ? input.slice(1) : input.slice(1, spaceIdx)).trim();
      const argText = spaceIdx === -1 ? "" : input.slice(spaceIdx + 1).trim();

      if (cmd === "clear") {
        session.messages = [{ role: "system", content: buildSystemPrompt(store.workspaceDir, session.agentMode, skills) }];
        session.parts = [];
        session.diffs = [];
        session.pendingPermission = null;
        store.saveSession(session);
        bus.emit(session.id, "turn.done", { session, workspaceFiles: store.listWorkspaceFiles() });
        res.json({ session, handledLocally: true });
        return;
      }

      if (cmd === "help") {
        const skillLines = skills.map((s) => `  /${s.name} - ${s.description}`).join("\n");
        const helpText = `Commands: /help, /clear, /tokens, /compact, /exit\nModes: Build (full tools), Plan (read-only)${skillLines ? `\nSkills:\n${skillLines}` : ""}`;
        session.messages.push({ role: "user", content: input });
        session.messages.push({ role: "assistant", content: helpText });
        store.saveSession(session);
        bus.emit(session.id, "turn.done", { session, workspaceFiles: store.listWorkspaceFiles() });
        res.json({ session, handledLocally: true });
        return;
      }

      if (cmd === "tokens") {
        const est = estimateTokens(session.messages);
        session.messages.push({ role: "user", content: input });
        session.messages.push({
          role: "assistant",
          content: `Estimated context tokens: ${est}. Cumulative session tokens: ${session.tokenTotals.total} (${session.tokenTotals.prompt} in, ${session.tokenTotals.completion} out).`,
        });
        store.saveSession(session);
        bus.emit(session.id, "turn.done", { session, workspaceFiles: store.listWorkspaceFiles() });
        res.json({ session, handledLocally: true });
        return;
      }

      if (cmd === "compact") {
        session.messages.push({ role: "user", content: input });
        const comp = await compactMessagesIfNeeded(session.messages, session.modelMode, true);
        session.messages = comp.messages;
        session.messages.push({
          role: "assistant",
          content: comp.compacted
            ? `Compacted conversation history (${comp.beforeTokens} -> ${comp.afterTokens} estimated tokens).`
            : "History is already compact.",
        });
        store.saveSession(session);
        bus.emit(session.id, "turn.done", { session, workspaceFiles: store.listWorkspaceFiles() });
        res.json({ session, handledLocally: true });
        return;
      }

      if (cmd === "exit") {
        session.messages.push({ role: "user", content: input });
        session.messages.push({ role: "assistant", content: "Session paused. Select or create a new session anytime." });
        store.saveSession(session);
        bus.emit(session.id, "turn.done", { session, workspaceFiles: store.listWorkspaceFiles() });
        res.json({ session, handledLocally: true });
        return;
      }

      const matchedSkill = skills.find((s) => s.name === cmd);
      if (!matchedSkill) {
        session.messages.push({ role: "user", content: input });
        session.messages.push({ role: "assistant", content: `Unknown command: /${cmd}` });
        store.saveSession(session);
        bus.emit(session.id, "turn.done", { session, workspaceFiles: store.listWorkspaceFiles() });
        res.json({ session, handledLocally: true });
        return;
      }

      const expanded = formatSkillMessage(matchedSkill, argText);
      addPart(session, {
        type: "info",
        title: `Loaded skill /${matchedSkill.name}`,
        detail: expanded.slice(0, 300),
      });
      session.messages.push({ role: "user", content: expanded });
    } else {
      session.messages.push({ role: "user", content: input });
    }

    store.saveSession(session);
    res.status(202).json({ accepted: true, session });

    void driveSessionTurn(session, autoApprove);
  });

  app.post("/api/sessions/:id/permission", (req, res) => {
    const session = store.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    if (!session.pendingPermission) {
      res.status(400).json({ error: "No pending permission request." });
      return;
    }
    const decision = req.body?.decision as PermissionDecision;
    if (!["allow_once", "always_allow", "deny"].includes(decision)) {
      res.status(400).json({ error: "Invalid permission decision." });
      return;
    }

    const pending = session.pendingPermission;
    session.pendingPermission = null;
    if (decision === "always_allow" && !session.alwaysAllowedTools.includes(pending.toolName)) {
      session.alwaysAllowedTools.push(pending.toolName);
    }

    const paused = pausedRuns.get(session.id);
    pausedRuns.delete(session.id);

    bus.emit(session.id, "permission.resolved", { callId: pending.callId, decision });

    if (!paused) {
      // Fallback if server restarted while a permission prompt was pending
      session.messages.push({
        role: "tool",
        tool_call_id: pending.callId,
        content: decision === "deny" ? "Denied: the user did not allow this action." : "Approved after restart; please retry tool call if needed.",
      });
      store.saveSession(session);
      res.status(202).json({ accepted: true, session });
      void driveSessionTurn(session, false);
      return;
    }

    store.saveSession(session);
    res.status(202).json({ accepted: true, session });
    void driveSessionTurn(session, paused.autoApprove, {
      calls: paused.calls,
      index: paused.index,
      decision: decision === "deny" ? "deny" : "allow",
    });
  });

  app.get("/api/workspace/files", (_req, res) => {
    res.json({ files: store.listWorkspaceFiles() });
  });

  app.get("/api/workspace/file", (req, res) => {
    const rel = String(req.query.path || "");
    const full = path.resolve(store.workspaceDir, rel);
    if (!isWithin(store.workspaceDir, full) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.status(404).json({ error: "Workspace file not found" });
      return;
    }
    res.json({ path: rel, content: fs.readFileSync(full, "utf8") });
  });

  app.post("/api/workspace/reset", (_req, res) => {
    const files = store.resetWorkspace();
    res.json({ files });
  });

  app.post("/api/tests/run", async (req, res) => {
    const phase = String(req.body?.phase ?? "all");
    const target = String(req.body?.target ?? "harness-cli");
    if (!["0", "1", "2", "3", "4", "5", "all"].includes(phase)) {
      res.status(400).json({ error: "Invalid phase. Must be 0-5 or all." });
      return;
    }
    if (!["harness-cli", "starter-js", "starter-py", "auto"].includes(target)) {
      res.status(400).json({ error: "Invalid target." });
      return;
    }
    const result = await runTestSuite(phase, target);
    res.json(result);
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: { port: PORT + 1 } },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(ROOT, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`Coding Harness OpenCode Workbench running at http://0.0.0.0:${PORT}`);
  });
  server.on("error", (err: NodeJS.ErrnoException) => {
    console.error(err.code === "EADDRINUSE"
      ? `Port ${PORT} is already in use. Stop the existing server or start with $env:PORT=${PORT + 1}; npm run dev.`
      : `Server failed to listen: ${err.message}`);
    process.exitCode = 1;
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
