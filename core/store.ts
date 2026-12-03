import fs from "node:fs";
import path from "node:path";
import { buildSystemPrompt } from "./agent.ts";
import { loadSkills } from "./skills.ts";
import { listAllFiles } from "./tools.ts";
import type { AgentMode, ModelMode, SessionRecord } from "./types.ts";

function copyDirRecursive(src: string, dest: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === "__pycache__" || entry.name === ".DS_Store") continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export class SessionStore {
  readonly dataDir: string;
  readonly sessionsDir: string;
  readonly workspaceDir: string;
  readonly repoRoot: string;

  constructor(repoRoot: string) {
    this.repoRoot = repoRoot;
    this.dataDir = path.join(repoRoot, ".harness-data");
    this.sessionsDir = path.join(this.dataDir, "sessions");
    this.workspaceDir = path.join(this.dataDir, "workspace");

    fs.mkdirSync(this.sessionsDir, { recursive: true });
    if (!fs.existsSync(this.workspaceDir) || fs.readdirSync(this.workspaceDir).length === 0) {
      this.resetWorkspace();
    }
  }

  resetWorkspace(): string[] {
    fs.rmSync(this.workspaceDir, { recursive: true, force: true });
    fs.mkdirSync(this.workspaceDir, { recursive: true });
    copyDirRecursive(path.join(this.repoRoot, "examples", "playground"), this.workspaceDir);
    copyDirRecursive(path.join(this.repoRoot, "examples", "skills"), path.join(this.workspaceDir, "skills"));
    return this.listWorkspaceFiles();
  }

  listWorkspaceFiles(): string[] {
    return listAllFiles(this.workspaceDir, this.workspaceDir);
  }

  private sessionFile(id: string): string {
    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "") || "default";
    return path.join(this.sessionsDir, `${safeId}.json`);
  }

  listSessions(): SessionRecord[] {
    if (!fs.existsSync(this.sessionsDir)) return [];
    const records: SessionRecord[] = [];
    for (const file of fs.readdirSync(this.sessionsDir)) {
      if (!file.endsWith(".json")) continue;
      try {
        const raw = fs.readFileSync(path.join(this.sessionsDir, file), "utf8");
        records.push(JSON.parse(raw) as SessionRecord);
      } catch {
        // Skip corrupt session file
      }
    }
    return records.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getSession(id: string): SessionRecord | null {
    const filePath = this.sessionFile(id);
    if (!fs.existsSync(filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8")) as SessionRecord;
    } catch {
      return null;
    }
  }

  createSession(opts?: { title?: string; agentMode?: AgentMode; modelMode?: ModelMode }): SessionRecord {
    const id = `ses_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const agentMode: AgentMode = opts?.agentMode === "plan" ? "plan" : "build";
    const defaultModel: ModelMode =
      opts?.modelMode || (process.env.LLM_BASE_URL && process.env.LLM_MODEL ? "env" : "mock");
    const skills = loadSkills(this.workspaceDir);
    const now = Date.now();
    const record: SessionRecord = {
      id,
      title: opts?.title || "New Session",
      agentMode,
      modelMode: defaultModel,
      createdAt: now,
      updatedAt: now,
      alwaysAllowedTools: [],
      tokenTotals: { prompt: 0, completion: 0, total: 0 },
      messages: [{ role: "system", content: buildSystemPrompt(this.workspaceDir, agentMode, skills) }],
      parts: [],
      diffs: [],
      pendingPermission: null,
    };
    this.saveSession(record);
    return record;
  }

  ensureDefaultSession(): SessionRecord {
    const existing = this.listSessions();
    if (existing.length > 0) return existing[0];
    return this.createSession({ title: "Playground Session" });
  }

  saveSession(record: SessionRecord): void {
    record.updatedAt = Date.now();
    fs.writeFileSync(this.sessionFile(record.id), JSON.stringify(record, null, 2), "utf8");
  }

  deleteSession(id: string): void {
    const filePath = this.sessionFile(id);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }
}
