# Snow Harness architecture

## Purpose and scope

Snow Harness is a TypeScript/React coding-assistant project with two front ends: an interactive terminal CLI and a local web workbench. Both call the same agent loop and tool implementation in `core/`. The CLI works in the directory from which it is launched. The web app uses a separate workspace copied from the bundled playground and example skills into `.harness-data/workspace`.

The model is an external OpenAI-compatible chat-completions service. Provider keys and model settings are read from environment variables or `.env`; the repository does not include provider credentials. `cli-snow` supplies the CLI's short snowfall intro. The agent loop and UI are project code, not a model or a claim of parity with another coding agent.

## Architecture at a glance

```text
CLI: harness/snow.mjs -> harness/cli.ts -> profiles / terminal UI
                                               |
Web: browser -> src/main.tsx -> src/App.tsx -> server.ts routes / SSE
                                               |                 |
                                               +------ core/agent.ts
                                                         |
                 +-------------------+-------------------+------------------+
                 |                   |                   |                  |
          core/provider.ts    core/tools.ts     core/compaction.ts   core/skills.ts
                 |                   |                   |                  |
        OpenAI-compatible API   filesystem + shell    provider summary    SKILL.md
                                     |
                               core/diff.ts

Web persistence: server.ts -> core/store.ts -> .harness-data/{sessions,workspace}
Live web events: server.ts -> core/bus.ts -> session SSE -> src/App.tsx
Tests: tests/run.py -> tests/framework.py + tests/cases.py -> harness.json target
```

## Explain it to someone: step by step

### Starting the CLI

1. Open a terminal in the project you want Snow Harness to work on. That folder is the CLI workspace, so relative file names and shell commands point there.
2. Run `npm run snow` (or `snow` after `npm link`). Node starts `harness/snow.mjs`, which loads `harness/cli.ts`.
3. The CLI loads `.env` settings without replacing values already set in the terminal. It reads the provider profile and checks whether it is attached to a real terminal.
4. In a terminal, `harness/terminal.ts` plays the short `cli-snow` animation, draws the welcome screen and opens a readline prompt. Tab completes slash commands and arrow keys recall earlier input. Piped input skips the animation.
5. The CLI prepares the system prompt with the workspace, operating system, mode and available skills. Its conversation stays in memory until the process exits.

### What happens after you ask for help

1. You type a request in plain language. `harness/cli.ts` adds it to the conversation and calls `runAgentLoop` from `core/agent.ts`.
2. The agent loop selects the tools allowed for the current mode. Build mode includes file writes, edits and shell commands; Plan mode advertises read-only tools. Mutating actions ask permission unless `--yes` is set.
3. Before a model request, `core/compaction.ts` estimates conversation size. If history is over the configured limit, it asks the provider to summarize older turns and keeps the recent conversation.
4. `core/provider.ts` sends the conversation to the selected OpenAI-compatible chat-completions API. It returns either a text answer or structured tool calls.
5. If the model answers in text, the CLI prints it and waits for the next request. If it asks for a tool, `core/tools.ts` checks and runs that operation in the CLI workspace.
6. For file edits, the tool calculates a diff through `core/diff.ts`. The tool result is added to the conversation, and the agent asks the model what to do next. This repeats until a final answer or the step limit.
7. Skills follow the same flow: `core/skills.ts` finds `skills/<name>/SKILL.md`; a slash command or `use_skill` loads its instructions into the conversation. The model may then use the normal tools to follow those instructions.

### Switching providers and commands

The default provider uses `LLM_BASE_URL`, `LLM_API_KEY` and `LLM_MODEL`. `harness/profiles.ts` also maps NVIDIA and Gemini environment settings. `/provider nvidia`, `/provider gemini` and `/provider default` choose which endpoint and key the shared provider module uses. `/model ID` changes the current model. The CLI does not print API keys. Switching profiles affects future requests; existing conversation history remains and will be sent to the newly selected provider.

`/plan` and `/build` change the current mode. `/new` or `/clear` drops conversation history. `/tokens` estimates context size, `/compact` summarizes older turns, `/help` lists commands and skills, and `/exit` quits.

### Starting the Web app

1. `npm run dev` starts `server.ts`, which creates the Express API and mounts Vite's development frontend. The `PORT` environment variable chooses the HTTP port.
2. The browser loads `index.html`, then `src/main.tsx` mounts `src/App.tsx` and the styles from `src/index.css`.
3. The UI requests session, file, document and workspace data from `server.ts`. It also sends prompts, mode changes, permission decisions, resets and test requests to that server.
4. `core/store.ts` saves Web sessions as JSON under `.harness-data/sessions` and provides an editable example workspace under `.harness-data/workspace`.
5. The server sends each prompt through the same `core/agent.ts` used by the CLI, with callbacks for streaming output, tools, permissions and diffs.
6. `core/bus.ts` relays live events to the server's SSE route. `src/App.tsx` listens for those events and updates the transcript, file diffs, permission UI and session state.
7. For production, `npm run build` creates `dist/`; with `NODE_ENV=production`, `npm start` serves that client bundle and the API from Express.

### One-minute explanation

> Snow Harness is a coding assistant with a terminal app and a browser app. Both use the same agent loop. You give it a task; the model answers or asks the harness to use a tool. The harness runs tools in the selected workspace and asks before edits or shell commands. It sends tool results back to the model so the model can finish the task. The CLI works in the folder where it starts; the Web app has a separate saved example workspace. Provider settings choose which compatible model handles the conversation.

## Runtime flows

### CLI flow

1. `harness/snow.mjs` starts the Snow CLI entry point. `package.json` exposes the same command as `npm run snow` and the `snow` binary.
2. `harness/cli.ts` loads `.env`, chooses the current working directory as the project, loads that project's skills, parses one-shot flags, and owns the conversation history.
3. In an interactive TTY, `harness/terminal.ts` presents the cli-snow animation, theme, readline prompt, command completion, and input history. Piped input and `-p` one-shot mode use the plain stdin path and do not play the animation.
4. `/provider` and `/model` in the CLI select the default, NVIDIA, or Gemini profile from `harness/profiles.ts`. That module maps profile configuration to the shared `LLM_*` variables used by `core/provider.ts`; API keys are not printed by the commands.
5. For each user turn, the CLI calls `runAgentLoop` from `core/agent.ts`. It displays the final response and tool activity. Write, edit, and command actions use the existing permission callback unless `--yes` is specified. `/plan` switches to the read-only tool set; `/build` enables build tools.

### Web flow

1. `index.html` is Vite's HTML entry. `src/main.tsx` mounts `src/App.tsx` and imports the shared CSS in `src/index.css`.
2. In development, `npm run dev` runs `tsx server.ts`; `server.ts` creates Express routes and mounts Vite middleware. In production, `npm run build` writes static assets to `dist/`, and `npm start` serves those assets from Express.
3. `src/App.tsx` loads sessions, docs, file lists and workspace content with HTTP requests. User messages, permissions, session controls, workspace reset and the test runner use further API routes in `server.ts`.
4. `server.ts` creates or loads sessions through `core/store.ts`. Web workspace edits are rooted in the persisted sandbox workspace, rather than the repository root.
5. For model turns, the server calls `runAgentLoop` with event callbacks. Those callbacks update session parts and emit events through `core/bus.ts`. The browser subscribes to `/api/sessions/:id/events` over Server-Sent Events (SSE), receives deltas, permission prompts, diffs and completion updates, then refreshes session state through the API.

## Shared agent and model path

`core/agent.ts` builds the system prompt, selects tools for Build or Plan, compacts messages before model calls, calls the provider, executes returned tool calls, asks for permission on mutating tools and continues until a final response or step limit. The web uses permission pausing and can resume pending calls; the CLI asks in the terminal unless `--yes` is active.

`core/provider.ts` handles `.env` parsing, the mock response path used by the web UI, OpenAI-compatible request construction, non-streaming responses, streaming SSE parsing, and bounded retry behavior. CLI provider selection changes the endpoint, key and model that this shared module reads. Gemini and NVIDIA use OpenAI-compatible chat-completions endpoints; models need to support the tool-call format this agent sends.

`core/tools.ts` defines the tool schemas and runs file read/write/edit, glob, grep, shell commands, skill loading and subagent execution. It also defines Build/Plan tool availability, permission classification, output truncation and edit previews. `core/diff.ts` computes line diffs for edits. `core/skills.ts` discovers project skills under `skills/<name>/SKILL.md`, parses their metadata and applies command arguments. `core/compaction.ts` estimates tokens and summarizes older conversation history through the provider or a local mock summary.

## File and directory reference

### Project root

| File | Purpose and connections |
|---|---|
| `README.md` | Project overview and starting point. |
| `setup.md` | CLI, Web, provider, test and troubleshooting instructions. |
| `architecture.md` | This architecture and file map. |
| `package.json` | Scripts, runtime/development dependencies and `snow` executable mapping. |
| `package-lock.json` | Locked npm dependency tree, including `cli-snow`. |
| `index.html` | Vite HTML entry, which loads the frontend module. |
| `vite.config.ts` | React plugin and Vite dev server defaults. `server.ts` also creates Vite middleware in development. |
| `tsconfig.json` | TypeScript compiler settings and included source roots. |
| `.env.example` | Names and safe blank/default values for local provider and server settings; copy to ignored `.env`. |
| `.gitignore` | Excludes local secrets, dependencies and generated/runtime files from version control. |
| `harness.json` | Test runner target; currently selects `node harness/cli.ts`. It is read by `tests/framework.py`. |
| `harness.example.json` | Example harness target configuration for workshop users. |
| `metadata.json` | Project/workshop metadata consumed by the surrounding project tooling, if present. |
| `build.txt` | Build-related output/artifact file; not an application entry point. |
| `dev.log` | Local development log output; not part of the runtime architecture. |

### `core/`: shared engine

| File | Purpose and connections |
|---|---|
| `core/agent.ts` | Main agent loop. Connects provider, compaction and tools; exposes hooks used by CLI and server. |
| `core/provider.ts` | Provider configuration, mock mode, HTTP requests, errors and streaming response parser. |
| `core/tools.ts` | Tool schemas, mode filtering, permission classification, filesystem/search/shell/skill/subagent execution and diff previews. |
| `core/compaction.ts` | Token estimates and older-history summaries; calls `core/provider.ts` when summarizing through a configured model. |
| `core/diff.ts` | Line-diff calculation used by tool previews and the web UI. |
| `core/skills.ts` | Skill file parsing/discovery and command argument expansion. |
| `core/store.ts` | Web session JSON persistence and sandbox workspace initialization/reset. Uses types, skills and file listing from core modules. |
| `core/bus.ts` | Per-session in-memory event subscriptions between server callbacks and SSE responses. |
| `core/types.ts` | Shared TypeScript types for messages, tools, sessions, diffs, permissions, skills and events. |

### `harness/`: terminal and workshop CLI entry points

| File | Purpose and connections |
|---|---|
| `harness/snow.mjs` | Node executable entry that imports the TypeScript CLI. Used by `npm run snow` and package binary `snow`. |
| `harness/cli.ts` | Interactive and one-shot coding agent. Owns CLI conversation, commands, permissions, mode and provider selection; calls `core/agent.ts`. |
| `harness/terminal.ts` | Readline prompt, history/completion, cli-snow startup animation and themed welcome screen. |
| `harness/profiles.ts` | Maps default/NVIDIA/Gemini profile configuration to the provider's `LLM_*` environment variables. |
| `harness/snow-animation.mjs` | Short, non-networked animation process powered by the `cli-snow` npm dependency. |
| `harness/main.py` | Python workshop/reference implementation selected when users configure the Python starter target. Not the Snow TypeScript CLI. |

### `server.ts`: web API and runtime

`server.ts` loads root `.env`, creates the Express application and `SessionStore`, serves docs/repository/workspace files, manages chat/session/permission routes, dispatches tests, relays agent callbacks through `EventBus`, and selects Vite middleware or built static assets. It is the connection point between `src/App.tsx` and the shared engine. Its tests route temporarily writes the selected command to `harness.json`, spawns the Python runner, and restores that file afterward.

### `src/`: browser client

| File | Purpose and connections |
|---|---|
| `src/main.tsx` | Browser bootstrap; mounts React `App` and global CSS. |
| `src/App.tsx` | Web workbench: API client, session and workspace views, chat, permission controls, SSE listeners, diffs, docs, files and test controls. Talks to `server.ts`. |
| `src/index.css` | Global layout, component styling, colors and responsive presentation for the Web UI. |

### `tests/`: workshop acceptance tests

| File | Purpose and connections |
|---|---|
| `tests/run.py` | Command-line test registry runner. Reads `harness.json` and executes selected phases. |
| `tests/framework.py` | Per-test temporary projects, fake provider setup, process execution and assertion helpers. |
| `tests/cases.py` | Acceptance cases for provider requests, tool use, conversation loop, permissions, skills, subagents and compaction. |
| `tests/mock_server.py` | Local fake OpenAI-compatible server used by tests; avoids paid provider calls. |

### `starter/`: alternate workshop submissions

| File | Purpose and connections |
|---|---|
| `starter/javascript/package.json` | Metadata for the standalone JavaScript starter. |
| `starter/javascript/index.js` | Minimal JavaScript starter harness launched by the workshop test selector. |
| `starter/python/main.py` | Python starter harness launched by the workshop test selector. |

### `examples/`: seed content and demos

| File | Purpose and connections |
|---|---|
| `examples/playground/README.md` | User-facing sample project description, copied into the web workspace. |
| `examples/playground/calc.py` | Example calculator used in tool and editing demonstrations. |
| `examples/playground/utils.py` | Example helper functions. |
| `examples/playground/test_calc.py` | Tests for the calculator sample. |
| `examples/playground/test_utils.py` | Tests for the helper sample. |
| `examples/skills/explain/SKILL.md` | Example skill for explaining code; copied into the web workspace. |
| `examples/skills/project-stats/SKILL.md` | Project statistics skill metadata/instructions. |
| `examples/skills/project-stats/scripts/stats.py` | Script invoked by the project-stats example skill. |
| `examples/skills/write-tests/SKILL.md` | Example skill instructions for writing tests. |

### `docs/`: workshop curriculum

| File | Purpose and connections |
|---|---|
| `docs/setup.md` | Workshop setup material; distinct from root `setup.md`. |
| `docs/primer.md` | Introductory concepts for the workshop. |
| `docs/contract.md` | Harness behavior contract taught by the workshop. |
| `docs/phase-0.md` … `docs/phase-5.md` | Progressive workshop material, from initial model call through stretch goals. `server.ts` registers these documents for the browser guide view. |
| `docs/glossary.md` | Workshop terminology reference. |
| `docs/troubleshooting.md` | Workshop troubleshooting reference. |

## Configuration and data locations

- Root `.env` holds local provider keys and settings. It is loaded by the CLI and server and is intentionally not included in this file map. Never commit or paste its secret values.
- `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` configure the default provider. `NVIDIA_API_KEY`, `NVIDIA_MODEL`, `GEMINI_API_KEY`, `GEMINI_MODEL` configure CLI profiles. `LLM_MAX_ATTEMPTS` sets the bounded retry maximum; `LLM_CONTEXT_LIMIT` and `LLM_COMMAND_TIMEOUT` control compaction and shell timeout. `SNOW_ANIMATION` controls the intro. `PORT` configures the web server.
- `.harness-data/sessions/*.json` contains web session state. `.harness-data/workspace/` contains editable sandbox files copied from examples. Both are created at runtime and ignored by Git.
- `dist/` contains generated production frontend output. `node_modules/` contains installed dependencies. Neither is source-of-truth architecture.

## Important boundaries and current limits

- The web sandbox and CLI workspace differ: web uses `.harness-data/workspace`; CLI operates in the process working directory.
- Both front ends share the same core agent and tools, so core behavior affects both entry points.
- `core/bus.ts` is an in-memory event relay. SSE is for the live web process; it is not a durable replay log.
- Web sessions persist to JSON, while CLI history exists only in process memory until exit.
- Provider profiles currently live only in the CLI; the Web UI chooses mock versus the single root `.env` provider.
- Provider compatibility depends on the chosen model supporting chat completions and function/tool calls. NVIDIA/Gemini behavior should be checked with the user's actual account and selected model.
- The tool shell executes user/model-requested commands in the selected workspace after permission policy. This is a trust boundary; the current project is a local harness, not an OS-level container sandbox.
- This map describes project files present in the repository. Ignored local files, secrets, installed dependency internals, Git internals, and generated build outputs are deliberately excluded or summarized.
