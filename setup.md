# Setup: CLI and Web

Run these commands from the repository root (`coding-harness`). The CLI and Web app are separate entry points; you do not need to start the Web server to use the CLI.

## Prerequisites

- Node.js 22 or newer and npm. Check with `node --version` and `npm --version`.
- Python 3 is needed only for the automated Python test suite and Python commands in the playground.

Install dependencies once:

```powershell
cd C:\Users\RADHE\Desktop\Harness\coding-harness
npm install
```

## Configure a provider for the CLI

Create `.env` if it does not exist:

```powershell
Copy-Item .env.example .env
```

Open `.env` in your editor and set `LLM_BASE_URL`, `LLM_MODEL`, and, if required by the provider, `LLM_API_KEY`. Use an OpenAI-compatible base URL ending at the API version path, such as `https://api.example.com/v1`; the harness adds `/chat/completions`. Keep `.env` private. Existing shell environment variables take precedence over `.env` values. The CLI requires a configured base URL and model; it has no built-in mock mode.

`LLM_MAX_ATTEMPTS=1` makes one provider request per agent step by default. Raise it to `2` or `3` only if you want retries after HTTP 429 responses. A tool-using turn can still require multiple model requests. `LLM_CONTEXT_LIMIT` controls automatic compaction and `LLM_COMMAND_TIMEOUT` is the shell-command timeout in seconds.

## Run the CLI (PowerShell)

Start an interactive coding session in the current directory. The terminal shows the workspace, model, and mode, then waits at `You >`. Ask for code explanations, edits, or commands in plain English; edits and commands ask permission before running:

```powershell
cd C:\Users\RADHE\Desktop\Harness\coding-harness
node harness/cli.ts
```

Run one prompt and exit:

```powershell
node harness/cli.ts -p "Inspect README.md and summarize it."
```

The CLI treats the directory where you start it as the project workspace. To work on another project, change to that directory first and invoke this repository's CLI by absolute path:

```powershell
cd C:\path\to\your-project
node C:\Users\RADHE\Desktop\Harness\coding-harness\harness\cli.ts -p "Inspect this project."
```

Flags: `--plan` allows read-only tools; `--yes` (or `-y`) approves file edits and shell commands without prompting. Use `node harness/cli.ts --plan -p "Explain the codebase"` for a read-only one-shot run. In interactive mode, `/help` lists commands and discovered skills, `/clear` resets chat history, `/tokens` shows the context estimate, `/compact` summarizes older history, and `/exit` quits. A skill in the current project's `skills/<name>/SKILL.md` can be invoked with `/<name> [arguments]`.

## Run the Web app (PowerShell)

The Web app can use the configured provider or its built-in mock provider. To use the mock, leave `LLM_BASE_URL` and `LLM_MODEL` blank and select **Built-in Mock LLM** in the interface.

For development:

```powershell
cd C:\Users\RADHE\Desktop\Harness\coding-harness
npm run dev
```

Open `http://localhost:3000`. Leave this terminal running; press Ctrl+C to stop it. If port 3000 is occupied, select a free port in the same PowerShell session:

```powershell
$env:PORT = "3107"
npm run dev
```

Then open `http://localhost:3107`. To return to the `.env` default later, run `Remove-Item Env:PORT`.

For a built client served by Node:

```powershell
npm run build
$env:NODE_ENV = "production"
npm start
```

Open `http://localhost:3000` (or your selected `PORT`). In another PowerShell session, `NODE_ENV` does not carry over; set it again when needed. Run `Remove-Item Env:NODE_ENV` before returning to development in the same session.

Web sessions and the example workspace persist under `.harness-data/`. **Reset** in the Sandbox Files panel restores the example workspace.

## macOS and Linux equivalents

After `npm install`, use the same `node harness/cli.ts`, `npm run dev`, and `npm run build` commands. To create `.env`, run `cp .env.example .env`. To change the Web port, run `PORT=3107 npm run dev`. To serve the build, run `NODE_ENV=production npm start`.

## Checks

```powershell
npm run lint
npm run build
python tests/run.py all
python tests/run.py 5
```

`harness.json` already selects `node harness/cli.ts` for the Python test runner. On macOS/Linux, use `python3` if `python` is unavailable. The Web app also has a **Tests** tab; it launches the Python runner, so Python must be installed for that feature.

## Troubleshooting

- **`EADDRINUSE` on port 3000:** Another server is listening there. Stop that server or set `PORT` as shown above. The development HMR socket uses the next port, so choose a port whose successor is also free.
- **CLI says `LLM_BASE_URL` or `LLM_MODEL` is missing:** Set both in `.env` or in the shell. Check for an empty shell variable overriding `.env`.
- **`python3.exe` opens the Microsoft Store on Windows:** Use `python` for terminal test commands; the Web test runner also selects `python` on Windows.
- **`npm install` warns about esbuild install scripts:** Check `npm run build`. If the build fails because esbuild is unavailable, review the warning with `npm install-scripts ls` and approve the required package according to your npm setup.

## Snow Harness terminal

Run `npm run snow` to open the **cli-snow** terminal theme. Use `/plan` for read-only planning and `/build` to enable edits and shell commands with approval. `/new` starts a fresh conversation. Arrow keys recall input, and Tab completes slash commands. The existing read, write, edit, search, shell, skills and subagent tools remain available.

For a command available from any project, run `npm link` once from this repository, then run `snow` in the project folder. Configure the provider in `.env` first. This is a local coding assistant; it does not implement every Claude Code or OpenCode integration. Conversations currently live in memory and end when you exit.

## Multiple API keys and model switching

Put `NVIDIA_API_KEY` and `NVIDIA_MODEL`, or `GEMINI_API_KEY` and `GEMINI_MODEL`, in `.env`. Use a model identifier enabled for your account that supports tool calling. Existing `LLM_*` settings remain the `default` provider.

Inside Snow Harness, use `/provider nvidia`, `/provider gemini`, or `/provider default`. Use `/model your-model-id` to change the current provider's model. `/provider` and `/model` show the current selection without showing keys. Changes last for this process; edit `.env` for startup defaults. Conversation history is retained and sent to the newly selected provider on the next prompt; use `/new` first if you want a fresh chat.

The requested `cli-snow` dependency supplies a brief startup snowfall. Set `SNOW_ANIMATION=false` to skip it. It only runs in an interactive terminal and makes no API requests.

Provider endpoint references: [Gemini OpenAI compatibility](https://ai.google.dev/gemini-api/docs/openai) and [NVIDIA LLM APIs](https://docs.api.nvidia.com/nim/reference/llm-apis).

## File approval and continuous snow

Interactive CLI sessions automatically approve write_file and edit_file. Use /approvals on to ask before file changes, /approvals off to approve them automatically, or /approvals to show the setting. Set SNOW_AUTO_APPROVE_WRITES=false in .env for prompts by default. Shell commands still ask permission; --yes approves all actions. Plan mode remains read-only. Piped and one-shot sessions keep prompting unless SNOW_AUTO_APPROVE_WRITES=true or --yes is set.

Snow continues in a reserved bottom terminal row while the interactive CLI runs. Set SNOW_ANIMATION=false to disable it. The footer restores the cursor and scroll region on exit.
