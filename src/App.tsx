import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";

type AgentMode = "build" | "plan";
type ModelMode = "mock" | "env";
type NavTab = "workspace" | "guides" | "tests" | "files";

interface DocEntry {
  id: string;
  title: string;
  relPath: string;
  group: string;
}

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

interface DiffLine {
  kind: "context" | "add" | "del";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

interface FileDiff {
  path: string;
  additions: number;
  deletions: number;
  lines: DiffLine[];
  isNewFile: boolean;
}

interface PendingPermission {
  callId: string;
  toolName: string;
  args: Record<string, string>;
  promptText: string;
  diff?: FileDiff;
}

interface SessionPart {
  id: string;
  type: string;
  title: string;
  detail: string;
  toolName?: string;
  status?: string;
  diff?: FileDiff;
  timestamp: number;
}

interface SessionRecord {
  id: string;
  title: string;
  agentMode: AgentMode;
  modelMode: ModelMode;
  createdAt: number;
  updatedAt: number;
  alwaysAllowedTools: string[];
  tokenTotals: { prompt: number; completion: number; total: number };
  messages: ChatMessage[];
  parts: SessionPart[];
  diffs: FileDiff[];
  pendingPermission: PendingPermission | null;
}

interface SessionSummary {
  id: string;
  title: string;
  agentMode: AgentMode;
  modelMode: ModelMode;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  diffCount: number;
}

function renderInline(text: string) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      return <code key={idx}>{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

function MarkdownView({ content }: { content: string }) {
  const lines = content.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim().startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      blocks.push(
        <pre key={`code-${i}`}>
          <code>{codeLines.join("\n")}</code>
        </pre>
      );
      continue;
    }

    if (line.trim().startsWith("|") && i + 1 < lines.length && lines[i + 1].includes("---")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const cells = lines[i]
          .trim()
          .replace(/^\||\|$/g, "")
          .split("|")
          .map((c) => c.trim());
        rows.push(cells);
        i++;
      }
      const header = rows[0] || [];
      const bodyRows = rows.slice(2);
      blocks.push(
        <table key={`tbl-${i}`}>
          <thead>
            <tr>
              {header.map((h, ci) => (
                <th key={ci}>{renderInline(h)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bodyRows.map((r, ri) => (
              <tr key={ri}>
                {r.map((cell, ci) => (
                  <td key={ci}>{renderInline(cell)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
      continue;
    }

    if (/^---+$/.test(line.trim())) {
      blocks.push(<hr key={`hr-${i}`} />);
      i++;
      continue;
    }

    const hMatch = line.match(/^(#{1,3})\s+(.*)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const text = hMatch[2];
      if (level === 1) blocks.push(<h1 key={`h-${i}`}>{renderInline(text)}</h1>);
      else if (level === 2) blocks.push(<h2 key={`h-${i}`}>{renderInline(text)}</h2>);
      else blocks.push(<h3 key={`h-${i}`}>{renderInline(text)}</h3>);
      i++;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={`ul-${i}`}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ul>
      );
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      blocks.push(
        <ol key={`ol-${i}`}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ol>
      );
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith("```") &&
      !/^#{1,3}\s+/.test(lines[i]) &&
      !/^---+$/.test(lines[i].trim()) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].trim().startsWith("|") && i + 1 < lines.length && lines[i + 1].includes("---"))
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(<p key={`p-${i}`}>{renderInline(paraLines.join(" "))}</p>);
  }

  return <div className="doc-prose">{blocks}</div>;
}

function DiffBlock({ diff }: { diff: FileDiff }) {
  return (
    <div className="diff-card">
      <div className="diff-card-head">
        <span>{diff.path}</span>
        <span className="tabular" style={{ color: "var(--muted)" }}>
          <span style={{ color: "var(--green)" }}>+{diff.additions}</span>{" "}
          <span style={{ color: "var(--red)" }}>-{diff.deletions}</span>
        </span>
      </div>
      <div className="diff-table">
        {diff.lines.map((line, i) => (
          <div key={i} className={`diff-line ${line.kind}`}>
            <span className="diff-ln">{line.oldLine ?? ""}</span>
            <span className="diff-ln">{line.newLine ?? ""}</span>
            <span>{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}</span>
            <span>{line.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function App() {
  const [tab, setTab] = useState<NavTab>("workspace");

  // Session & Workspace state
  const [envConfigured, setEnvConfigured] = useState(false);
  const [envModel, setEnvModel] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const [session, setSession] = useState<SessionRecord | null>(null);
  const [estimatedTokens, setEstimatedTokens] = useState(0);
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([]);
  const [autoApprove, setAutoApprove] = useState(false);
  const [promptInput, setPromptInput] = useState("");
  const [streamingText, setStreamingText] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [workspaceError, setWorkspaceError] = useState("");

  // Right inspector state
  const [inspectorFile, setInspectorFile] = useState<{ path: string; content: string } | null>(null);
  const [inspectorView, setInspectorView] = useState<"file" | "diff">("file");

  // Docs state
  const [docs, setDocs] = useState<DocEntry[]>([]);
  const [selectedDocId, setSelectedDocId] = useState("readme");
  const [docContent, setDocContent] = useState("");

  // Repo files state
  const [repoFiles, setRepoFiles] = useState<string[]>([]);
  const [selectedRepoFile, setSelectedRepoFile] = useState("core/agent.ts");
  const [repoFileContent, setRepoFileContent] = useState("");

  // Tests state
  const [testPhase, setTestPhase] = useState("all");
  const [testTarget, setTestTarget] = useState("harness-cli");
  const [testRunning, setTestRunning] = useState(false);
  const [testResult, setTestResult] = useState<{ code: number; output: string } | null>(null);

  const timelineEndRef = useRef<HTMLDivElement | null>(null);

  async function refreshSessions(pickId?: string) {
    const res = await fetch("/api/sessions");
    const data = await res.json();
    setEnvConfigured(Boolean(data.envConfigured));
    setEnvModel(data.model || null);
    setSessions(data.sessions || []);
    setWorkspaceFiles(data.workspaceFiles || []);
    const targetId = pickId || activeSessionId || data.sessions?.[0]?.id;
    if (targetId) {
      setActiveSessionId(targetId);
      await loadSession(targetId);
    }
  }

  async function loadSession(id: string) {
    const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`);
    if (!res.ok) return;
    const data = await res.json();
    setSession(data.session);
    setEstimatedTokens(data.estimatedTokens || 0);
    setWorkspaceFiles(data.workspaceFiles || []);
  }

  useEffect(() => {
    void refreshSessions();
    fetch("/api/docs")
      .then((r) => r.json())
      .then((d) => setDocs(d.docs || []))
      .catch(() => {});
    fetch("/api/repo-files")
      .then((r) => r.json())
      .then((d) => setRepoFiles(d.files || []))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Subscribe to SSE event stream for active session
  useEffect(() => {
    if (!activeSessionId) return;
    const es = new EventSource(`/api/sessions/${encodeURIComponent(activeSessionId)}/events`);

    es.addEventListener("message.delta", (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as { payload: { delta?: string } };
        if (parsed.payload.delta) {
          setStreamingText((prev) => prev + parsed.payload.delta);
        }
      } catch {
        // ignore
      }
    });

    es.addEventListener("message.complete", () => {
      setStreamingText("");
      void loadSession(activeSessionId);
    });

    es.addEventListener("part.added", () => {
      void loadSession(activeSessionId);
    });

    es.addEventListener("file.diff", (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as {
          payload: { workspaceFiles?: string[]; diff?: FileDiff };
        };
        if (parsed.payload.workspaceFiles) setWorkspaceFiles(parsed.payload.workspaceFiles);
        if (parsed.payload.diff && inspectorFile?.path === parsed.payload.diff.path) {
          void openWorkspaceFile(parsed.payload.diff.path);
        }
      } catch {
        // ignore
      }
      void loadSession(activeSessionId);
    });

    es.addEventListener("permission.asked", () => {
      setIsStreaming(false);
      setStreamingText("");
      void loadSession(activeSessionId);
    });

    es.addEventListener("turn.done", (ev) => {
      setIsStreaming(false);
      setStreamingText("");
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as {
          payload: { session?: SessionRecord; workspaceFiles?: string[] };
        };
        if (parsed.payload.session) setSession(parsed.payload.session);
        if (parsed.payload.workspaceFiles) setWorkspaceFiles(parsed.payload.workspaceFiles);
      } catch {
        // ignore
      }
      void refreshSessions(activeSessionId);
    });

    es.addEventListener("error", (ev) => {
      setIsStreaming(false);
      setStreamingText("");
      try {
        const data = (ev as MessageEvent).data;
        if (data) {
          const parsed = JSON.parse(data) as { payload?: { error?: string } };
          if (parsed.payload?.error) setWorkspaceError(parsed.payload.error);
        }
      } catch {
        // ignore connection reconnect noise
      }
    });

    return () => {
      es.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId]);

  useEffect(() => {
    timelineEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [session?.messages.length, streamingText, session?.pendingPermission]);

  useEffect(() => {
    if (!selectedDocId) return;
    fetch(`/api/docs/${encodeURIComponent(selectedDocId)}`)
      .then((r) => r.json())
      .then((d) => setDocContent(d.content || ""))
      .catch(() => setDocContent("Failed to load document."));
  }, [selectedDocId]);

  useEffect(() => {
    if (!selectedRepoFile) return;
    fetch(`/api/repo-file?path=${encodeURIComponent(selectedRepoFile)}`)
      .then((r) => r.json())
      .then((d) => setRepoFileContent(d.content || ""))
      .catch(() => setRepoFileContent("Failed to load file."));
  }, [selectedRepoFile]);

  async function createNewSession() {
    setWorkspaceError("");
    const res = await fetch("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agentMode: session?.agentMode || "build",
        modelMode: session?.modelMode || (envConfigured ? "env" : "mock"),
      }),
    });
    const data = await res.json();
    if (data.session?.id) {
      setTab("workspace");
      await refreshSessions(data.session.id);
    }
  }

  async function deleteSessionById(id: string) {
    const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
    const data = await res.json();
    await refreshSessions(id === activeSessionId ? data.activeSessionId : activeSessionId);
  }

  async function updateSessionConfig(patch: { agentMode?: AgentMode; modelMode?: ModelMode }) {
    if (!activeSessionId) return;
    const res = await fetch(`/api/sessions/${encodeURIComponent(activeSessionId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (data.session) setSession(data.session);
    void refreshSessions(activeSessionId);
  }

  async function sendPrompt(overrideText?: string) {
    if (!activeSessionId || isStreaming || session?.pendingPermission) return;
    const input = (overrideText ?? promptInput).trim();
    if (!input) return;

    setWorkspaceError("");
    if (overrideText === undefined) setPromptInput("");
    setIsStreaming(true);
    setStreamingText("");

    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(activeSessionId)}/message`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input, autoApprove }),
      });
      const data = await res.json();
      if (!res.ok) {
        setIsStreaming(false);
        setWorkspaceError(data.error || "Request failed");
      } else if (data.handledLocally) {
        setIsStreaming(false);
        setSession(data.session);
        void refreshSessions(activeSessionId);
      } else if (data.session) {
        setSession(data.session);
      }
    } catch (err) {
      setIsStreaming(false);
      setWorkspaceError((err as Error).message);
    }
  }

  async function resolvePermission(decision: "allow_once" | "always_allow" | "deny") {
    if (!activeSessionId) return;
    setWorkspaceError("");
    setIsStreaming(true);
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(activeSessionId)}/permission`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      const data = await res.json();
      if (!res.ok) {
        setIsStreaming(false);
        setWorkspaceError(data.error || "Permission resolution failed");
      } else if (data.session) {
        setSession(data.session);
      }
    } catch (err) {
      setIsStreaming(false);
      setWorkspaceError((err as Error).message);
    }
  }

  async function clearActiveSession() {
    if (!activeSessionId) return;
    setWorkspaceError("");
    const res = await fetch(`/api/sessions/${encodeURIComponent(activeSessionId)}/clear`, {
      method: "POST",
    });
    const data = await res.json();
    if (data.session) setSession(data.session);
    void refreshSessions(activeSessionId);
  }

  async function openWorkspaceFile(rel: string) {
    const res = await fetch(`/api/workspace/file?path=${encodeURIComponent(rel)}`);
    if (!res.ok) return;
    const data = await res.json();
    setInspectorFile(data);
    const hasDiff = session?.diffs.some((d) => d.path === rel);
    setInspectorView(hasDiff ? "diff" : "file");
  }

  async function resetSandboxWorkspace() {
    const res = await fetch("/api/workspace/reset", { method: "POST" });
    const data = await res.json();
    setWorkspaceFiles(data.files || []);
    if (inspectorFile) {
      void openWorkspaceFile(inspectorFile.path);
    }
  }

  async function executeTests() {
    if (testRunning) return;
    setTestRunning(true);
    try {
      const res = await fetch("/api/tests/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phase: testPhase, target: testTarget }),
      });
      const data = await res.json();
      setTestResult(data);
    } catch (err) {
      setTestResult({ code: 1, output: `Failed to run tests: ${(err as Error).message}` });
    } finally {
      setTestRunning(false);
    }
  }

  const docGroups = Array.from(new Set(docs.map((d) => d.group)));
  const visibleMessages = (session?.messages || []).filter((m) => m.role !== "system");
  const activeInspectorDiff = inspectorFile
    ? session?.diffs.find((d) => d.path === inspectorFile.path) || null
    : null;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-wordmark">Coding Harness</div>
        <nav className="topnav" aria-label="Primary navigation">
          <button
            className={`topnav-link ${tab === "workspace" ? "active" : ""}`}
            onClick={() => setTab("workspace")}
          >
            Workspace
          </button>
          <button
            className={`topnav-link ${tab === "guides" ? "active" : ""}`}
            onClick={() => setTab("guides")}
          >
            Guides
          </button>
          <button
            className={`topnav-link ${tab === "tests" ? "active" : ""}`}
            onClick={() => setTab("tests")}
          >
            Tests
          </button>
          <button
            className={`topnav-link ${tab === "files" ? "active" : ""}`}
            onClick={() => setTab("files")}
          >
            Files
          </button>
        </nav>
        <button className="btn btn-primary" onClick={createNewSession}>
          New Session
        </button>
      </header>

      {tab === "workspace" && (
        <div className={`ide-layout ${inspectorFile ? "" : "no-inspector"}`}>
          <aside className="left-rail">
            <div className="rail-section">
              <div className="rail-header">
                <span className="rail-title">Sessions</span>
                <button className="rail-link-btn" onClick={createNewSession}>
                  + New
                </button>
              </div>
              {sessions.map((s) => (
                <div
                  key={s.id}
                  className={`session-row ${s.id === activeSessionId ? "active" : ""}`}
                  onClick={() => {
                    setActiveSessionId(s.id);
                    void loadSession(s.id);
                  }}
                >
                  <div className="session-main">
                    <div className="session-title">{s.title}</div>
                    <div className="session-meta">
                      <span>{s.agentMode === "plan" ? "Plan" : "Build"}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular">{s.messageCount} msgs</span>
                      {s.diffCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular">{s.diffCount} diffs</span>
                        </>
                      )}
                    </div>
                  </div>
                  {sessions.length > 1 && (
                    <button
                      className="session-del"
                      title="Delete session"
                      onClick={(e) => {
                        e.stopPropagation();
                        void deleteSessionById(s.id);
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className="rail-section" style={{ borderBottom: "none" }}>
              <div className="rail-header">
                <span className="rail-title">Sandbox Files</span>
                <button className="rail-link-btn" onClick={resetSandboxWorkspace}>
                  Reset
                </button>
              </div>
              {workspaceFiles.map((f) => {
                const diff = session?.diffs.find((d) => d.path === f);
                return (
                  <button
                    key={f}
                    className={`file-row ${inspectorFile?.path === f ? "active" : ""}`}
                    onClick={() => void openWorkspaceFile(f)}
                  >
                    <span className="file-name">{f}</span>
                    {diff && (
                      <span className="file-diff-stat tabular">
                        +{diff.additions}/-{diff.deletions}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </aside>

          <section className="center-col">
            <div className="subtoolbar">
              <div className="subtoolbar-group">
                <div className="segmented" role="group" aria-label="Agent Mode">
                  <button
                    className={`seg-btn ${session?.agentMode === "build" ? "active-build" : ""}`}
                    onClick={() => void updateSessionConfig({ agentMode: "build" })}
                  >
                    Build
                  </button>
                  <button
                    className={`seg-btn ${session?.agentMode === "plan" ? "active-plan" : ""}`}
                    onClick={() => void updateSessionConfig({ agentMode: "plan" })}
                  >
                    Plan (Read-Only)
                  </button>
                </div>

                <select
                  aria-label="LLM Provider Mode"
                  value={session?.modelMode || "mock"}
                  onChange={(e) => void updateSessionConfig({ modelMode: e.target.value as ModelMode })}
                >
                  <option value="mock">Built-in Mock LLM</option>
                  <option value="env" disabled={!envConfigured}>
                    {envConfigured ? `Configured LLM (${envModel})` : "Configured LLM (not set in .env)"}
                  </option>
                </select>

                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={autoApprove}
                    onChange={(e) => setAutoApprove(e.target.checked)}
                  />
                  <span>Auto-approve (--yes)</span>
                </label>
              </div>

              <div className="subtoolbar-group">
                <span className="tabular" style={{ fontSize: 12, color: "var(--muted)" }}>
                  {estimatedTokens} est · {session?.tokenTotals.total ?? 0} used
                </span>
                <button className="btn" onClick={clearActiveSession}>
                  Clear
                </button>
              </div>
            </div>

            {workspaceError && <div className="error-banner">{workspaceError}</div>}

            <div className="timeline">
              {visibleMessages.length === 0 && !streamingText ? (
                <div className="empty-workspace">
                  <h2>OpenCode-Inspired Agent Workspace</h2>
                  <p>
                    {session?.agentMode === "plan"
                      ? "Plan mode is active: read_file, glob, grep, and skills are enabled; edits and shell commands are blocked."
                      : "Build mode is active: full tool loop with diff previews and interactive permission gates."}
                  </p>
                  <div className="starter-prompts">
                    <button
                      className="starter-prompt-btn"
                      onClick={() => void sendPrompt("Inspect calc.py")}
                    >
                      Inspect calc.py
                    </button>
                    <button
                      className="starter-prompt-btn"
                      onClick={() => void sendPrompt("Fix subtraction bug in calc.py")}
                    >
                      Fix subtraction bug (edit diff)
                    </button>
                    <button
                      className="starter-prompt-btn"
                      onClick={() => void sendPrompt("How big is this project? (project stats)")}
                    >
                      Run project-stats skill
                    </button>
                    <button
                      className="starter-prompt-btn"
                      onClick={() => void sendPrompt("Run tests")}
                    >
                      Run playground unit tests
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {visibleMessages.map((m, idx) => (
                    <div key={idx} className={`msg-block ${m.role}`}>
                      <div className="msg-header">
                        <span className="msg-role-label">{m.role}</span>
                        {m.tool_call_id && <span className="tabular">{m.tool_call_id}</span>}
                      </div>
                      {m.content && <div className="msg-body">{m.content}</div>}
                      {m.tool_calls &&
                        m.tool_calls.map((tc) => (
                          <div key={tc.id} className="tool-call-line">
                            {tc.function.name}({tc.function.arguments})
                          </div>
                        ))}
                    </div>
                  ))}

                  {session?.diffs && session.diffs.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      {session.diffs.map((d) => (
                        <DiffBlock key={d.path} diff={d} />
                      ))}
                    </div>
                  )}

                  {streamingText && (
                    <div className="msg-block assistant">
                      <div className="msg-header">
                        <span className="msg-role-label">assistant</span>
                        <span>Streaming</span>
                      </div>
                      <div className="msg-body">{streamingText}</div>
                    </div>
                  )}
                </>
              )}
              <div ref={timelineEndRef} />
            </div>

            {session?.pendingPermission && (
              <div className="permission-gate">
                <div className="permission-top">
                  <div className="permission-prompt">
                    <strong>Permission required:</strong>{" "}
                    <span className="tabular">{session.pendingPermission.promptText}</span>
                  </div>
                  <div className="subtoolbar-group">
                    <button
                      className="btn btn-allow"
                      disabled={isStreaming}
                      onClick={() => void resolvePermission("allow_once")}
                    >
                      Allow Once
                    </button>
                    <button
                      className="btn btn-allow"
                      disabled={isStreaming}
                      onClick={() => void resolvePermission("always_allow")}
                    >
                      Always Allow {session.pendingPermission.toolName}
                    </button>
                    <button
                      className="btn btn-deny"
                      disabled={isStreaming}
                      onClick={() => void resolvePermission("deny")}
                    >
                      Deny
                    </button>
                  </div>
                </div>
                {session.pendingPermission.diff && <DiffBlock diff={session.pendingPermission.diff} />}
              </div>
            )}

            <div className="composer-wrap">
              <div className="composer-inner">
                <div className="slash-row">
                  <span>Commands:</span>
                  <button className="slash-btn" onClick={() => void sendPrompt("/help")}>
                    /help
                  </button>
                  <button className="slash-btn" onClick={() => void sendPrompt("/tokens")}>
                    /tokens
                  </button>
                  <button className="slash-btn" onClick={() => void sendPrompt("/compact")}>
                    /compact
                  </button>
                  <button className="slash-btn" onClick={() => void sendPrompt("/explain calc.py")}>
                    /explain calc.py
                  </button>
                </div>
                <form
                  className="composer-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void sendPrompt();
                  }}
                >
                  <input
                    type="text"
                    value={promptInput}
                    onChange={(e) => setPromptInput(e.target.value)}
                    placeholder={
                      session?.agentMode === "plan"
                        ? "Ask in Plan mode (read_file, glob, grep, skills)..."
                        : "Ask in Build mode or run a slash command (/help, /explain calc.py)..."
                    }
                    disabled={isStreaming || Boolean(session?.pendingPermission)}
                  />
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={isStreaming || Boolean(session?.pendingPermission) || !promptInput.trim()}
                  >
                    {isStreaming ? "Running..." : "Send"}
                  </button>
                </form>
              </div>
            </div>
          </section>

          {inspectorFile && (
            <aside className="inspector-pane">
              <div className="inspector-head">
                <span className="tabular" style={{ fontSize: 12.5, overflow: "hidden", textOverflow: "ellipsis" }}>
                  {inspectorFile.path}
                </span>
                <div className="subtoolbar-group">
                  {activeInspectorDiff && (
                    <div className="segmented">
                      <button
                        className={`seg-btn ${inspectorView === "file" ? "active" : ""}`}
                        onClick={() => setInspectorView("file")}
                      >
                        File
                      </button>
                      <button
                        className={`seg-btn ${inspectorView === "diff" ? "active" : ""}`}
                        onClick={() => setInspectorView("diff")}
                      >
                        Diff
                      </button>
                    </div>
                  )}
                  <button className="rail-link-btn" onClick={() => setInspectorFile(null)}>
                    Close
                  </button>
                </div>
              </div>
              <div className="inspector-body">
                {inspectorView === "diff" && activeInspectorDiff ? (
                  <DiffBlock diff={activeInspectorDiff} />
                ) : (
                  <pre className="code-viewer">{inspectorFile.content}</pre>
                )}
              </div>
            </aside>
          )}
        </div>
      )}

      {tab === "guides" && (
        <div className="split-view">
          <aside className="sidebar-list">
            {docGroups.map((group) => (
              <div key={group}>
                <div className="sidebar-group-title">{group}</div>
                {docs
                  .filter((d) => d.group === group)
                  .map((d) => (
                    <button
                      key={d.id}
                      className={`sidebar-btn ${selectedDocId === d.id ? "active" : ""}`}
                      onClick={() => setSelectedDocId(d.id)}
                    >
                      {d.title}
                    </button>
                  ))}
              </div>
            ))}
          </aside>
          <main className="content-scroll">
            <MarkdownView content={docContent} />
          </main>
        </div>
      )}

      {tab === "tests" && (
        <div className="center-col" style={{ flex: 1 }}>
          <div className="subtoolbar">
            <div className="subtoolbar-group">
              <label style={{ fontSize: 13 }}>
                Phase{" "}
                <select value={testPhase} onChange={(e) => setTestPhase(e.target.value)}>
                  <option value="all">All required phases (0-4)</option>
                  <option value="5">Phase 5 - Stretch goals</option>
                  <option value="0">Phase 0 - Talk to the LLM</option>
                  <option value="1">Phase 1 - Tools (read_file)</option>
                  <option value="2">Phase 2 - Agent loop &amp; slash commands</option>
                  <option value="3">Phase 3 - Write, run &amp; permissions</option>
                  <option value="4">Phase 4 - Skills</option>
                </select>
              </label>

              <label style={{ fontSize: 13 }}>
                Target{" "}
                <select value={testTarget} onChange={(e) => setTestTarget(e.target.value)}>
                  <option value="harness-cli">Modular CLI (harness/cli.ts)</option>
                  <option value="starter-js">Starter JS (starter/javascript/index.js)</option>
                  <option value="starter-py">Starter Python (starter/python/main.py)</option>
                  <option value="auto">harness.json / Auto</option>
                </select>
              </label>
            </div>
            <button className="btn btn-primary" disabled={testRunning} onClick={() => void executeTests()}>
              {testRunning ? "Running Suite..." : "Run Tests"}
            </button>
          </div>
          <div className="content-scroll">
            <p style={{ fontSize: 13.5, color: "var(--muted)", marginTop: 0 }}>
              Executes <code>python3 tests/run.py {testPhase}</code> against the local mock LLM server.
              Select <code>harness/cli.ts</code> to verify the full modular CLI across Phases 0–5.
            </p>
            <pre
              className="code-viewer"
              style={{
                padding: 16,
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: 8,
              }}
            >
              {testResult ? testResult.output : 'Click "Run Tests" to execute the automated test suite.'}
            </pre>
          </div>
        </div>
      )}

      {tab === "files" && (
        <div className="split-view">
          <aside className="sidebar-list">
            <div className="sidebar-group-title">Project Modules &amp; Examples</div>
            {repoFiles.map((f) => (
              <button
                key={f}
                className={`sidebar-btn tabular ${selectedRepoFile === f ? "active" : ""}`}
                onClick={() => setSelectedRepoFile(f)}
              >
                {f}
              </button>
            ))}
          </aside>
          <main className="center-col" style={{ flex: 1 }}>
            <div className="subtoolbar">
              <span className="tabular" style={{ fontSize: 13 }}>
                {selectedRepoFile}
              </span>
            </div>
            <div className="content-scroll">
              <pre className="code-viewer">{repoFileContent}</pre>
            </div>
          </main>
        </div>
      )}
    </div>
  );
}
