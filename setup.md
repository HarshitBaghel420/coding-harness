# Setup Guide (CLI & Web UI)

This guide explains how to configure environment variables and start both the **Web UI** (OpenCode-inspired IDE workbench) and the **CLI Harness** (`harness/cli.ts`).

---

## 1. Prerequisites

- **Node.js 22+** (required for native TypeScript execution via `node server.ts` and `node harness/cli.ts`)
- **npm** (for installing Node.js dependencies)
- **Python 3.8+** (optional; only needed to run the `tests/run.py` suite and Python playground scripts)

Install Node.js dependencies once from the repository root:

```bash
npm install
```

---

## 2. Environment Configuration (`.env`)

Copy `.env.example` to `.env` in the repository root:

```bash
cp .env.example .env
```

### Environment Variables

| Variable | Default | Required For | Description |
|---|---|---|---|
| `LLM_BASE_URL` | `""` | CLI & Env Web Mode | OpenAI-compatible API base URL (requests are sent to `<LLM_BASE_URL>/chat/completions`). |
| `LLM_API_KEY` | `""` | CLI & Env Web Mode | Provider API key sent in `Authorization: Bearer <key>`. Kept server-side only; never sent to the browser. |
| `LLM_MODEL` | `""` | CLI & Env Web Mode | Model identifier passed in the request body (`"model"`). |
| `LLM_COMMAND_TIMEOUT` | `120` | CLI & Web UI | Timeout in seconds (2 minutes) before `run_command` kills a running shell command. |
| `LLM_CONTEXT_LIMIT` | `100000` | CLI & Web UI | Estimated token threshold (`chars / 4`) that triggers automatic conversation compaction. |
| `PORT` | `3000` | Web UI Server | HTTP port for the Express + Vite server (`0.0.0.0`). |

> **Precedence Rule:** Both `server.ts` and `harness/cli.ts` load `.env` without overwriting environment variables already set in your shell. This ensures test runners (`tests/run.py` / `tests/mock_server.py`) can safely override `LLM_BASE_URL` and `LLM_MODEL`.

### Example Provider Configurations

**Groq**
```env
LLM_BASE_URL=https://api.groq.com/openai/v1
LLM_API_KEY=gsk_your_key
LLM_MODEL=openai/gpt-oss-120b
```

**Google Gemini (OpenAI-compatible endpoint)**
```env
LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
LLM_API_KEY=your_gemini_key
LLM_MODEL=gemini-2.5-flash
```

**OpenRouter**
```env
LLM_BASE_URL=https://openrouter.ai/api/v1
LLM_API_KEY=sk-or-your_key
LLM_MODEL=openrouter/free
```

**Ollama (Local, no API key needed)**
```env
LLM_BASE_URL=http://localhost:11434/v1
LLM_API_KEY=ollama
LLM_MODEL=qwen2.5-coder:7b
```

**Mock Mode (Web UI without API keys)**  
If `LLM_BASE_URL` and `LLM_MODEL` are left blank, the Web UI automatically defaults to **Built-in Mock LLM**, letting you test Build/Plan modes, diffs, skills, and permission prompts without external credentials.

---

## 3. Starting the Web UI

The Web UI runs an Express HTTP/SSE server (`server.ts`) paired with the React frontend (`src/`).

### Development Mode

```bash
npm run dev
```

Starts `tsx server.ts` with Vite middleware on `http://0.0.0.0:3000` (or `PORT` if overridden).

### Production Mode

```bash
npm run build
NODE_ENV=production npm start
```

Builds the client bundle into `dist/` and runs `node server.ts` to serve the static bundle and API/SSE routes on port `3000`.

### Web Persistence

Sessions (`messages`, `parts`, `diffs`, `tokenTotals`) and the sandboxed workspace (seeded from `examples/playground` and `examples/skills`) are stored in `.harness-data/` on the server so work persists across browser reloads and server restarts. Use **Reset** in the Sandbox Files rail to restore the original playground files.

---

## 4. Starting the CLI Harness

The modular CLI (`harness/cli.ts`) shares the same `core/` agent engine, tools, compaction, and Build/Plan rules as the Web UI.

### Prerequisites for CLI

`harness/cli.ts` requires `LLM_BASE_URL` and `LLM_MODEL` to be set (either in `.env` or exported in your shell).

### Interactive Chat Mode

```bash
node harness/cli.ts
```

### One-Shot Mode (`-p`)

```bash
node harness/cli.ts -p "Inspect calc.py and explain what it does."
```

### Flags

| Flag | Effect |
|---|---|
| `-p "<prompt>"` | Runs one prompt, prints the final answer to `stdout`, and exits. |
| `--yes` (or `-y`) | Auto-approves `write_file`, `edit_file`, and `run_command` without prompting. |
| `--plan` | Starts in read-only **Plan** mode (`read_file`, `glob`, `grep`, `use_skill`, `run_subagent` only). |

### Slash Commands (CLI & Web UI)

- `/help` — List available commands and skills discovered in `skills/`.
- `/clear` — Reset conversation history back to the system prompt.
- `/tokens` — Print estimated context token count.
- `/compact` — Force conversation history compaction.
- `/<skill-name> [args]` — Load a skill from `skills/<name>/SKILL.md` (e.g., `/explain calc.py`).
- `/exit` — Exit chat mode cleanly.

---

## 5. Running the Automated Test Suite

You can run the Phase 0–5 tests either from the **Tests** tab in the Web UI or from the terminal.

To run from the terminal against `harness/cli.ts`:

```bash
echo '{"command": ["node", "harness/cli.ts"]}' > harness.json
python3 tests/run.py all
python3 tests/run.py 5
```

Or use the workshop's built-in mock LLM server manually for standalone CLI testing without spending provider quota:

```bash
python3 tests/mock_server.py
```

Then copy the printed `LLM_BASE_URL`, `LLM_MODEL`, and `LLM_API_KEY` into a second terminal and run `node harness/cli.ts`.
