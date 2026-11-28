# EditInClaude

English | [简体中文](README.zh-CN.md)

[![CI](https://github.com/yixuanG/edit-in-claude/actions/workflows/ci.yml/badge.svg)](https://github.com/yixuanG/edit-in-claude/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.12-brightgreen.svg)](package.json)

Local-first WYSIWYG Markdown side editor for Claude Code (CLI and Desktop): edit `.md` files beside the chat, press `⌘L` to quote a selection with an instruction into the conversation, and jump back to every edit the agent makes.

![EditInClaude demo](docs/demo.gif)

## Why

Writing specs, design docs, or notes with a coding agent usually means bouncing between Claude Code and VS Code or Typora, copying snippets back and forth, and hunting for what the agent changed on disk. EditInClaude puts a live Markdown editor right next to the chat so both you and Claude work on the same file with conflict-safe sync, structured selection quotes, and one-click jump-back highlights.

## Features

- **WYSIWYG Markdown editing**: powered by [Milkdown Crepe](https://milkdown.dev/) with file tabs (auto-saves before switching), `⌘P` fuzzy quick open and file creation, heading outline, read-only source view, live Mermaid diagram previews, LaTeX math, light/dark themes, and 1.2s autosave.
- **Selection-to-chat quoting (`⌘L`)**: highlight any passage and attach a one-line instruction. **Add to chat** puts a short reference like `‹docs/plan.md:12-14›` and your instruction in the composer, and the passage itself (file path, nearest heading, line range) is attached as context when you send. **Send now** sends the full quote at once. If the desktop composer rejects a direct fill, the quote is parked and rides along with your next message.
- **Agent-to-editor jump-back**: `/md-locate` or the `md_locate` tool opens the target file if needed, scrolls to the excerpt or line range, and flashes it in place.
- **Byte-exact preservation**: untouched Markdown blocks and YAML frontmatter are written back byte-for-byte; only edited blocks are re-serialized so diffs stay minimal.
- **Conflict-safe local sync**: every write checks `baseHash` under a per-path lock, external edits stream over SSE, and concurrent changes open a diff bar (load disk version vs. overwrite) instead of silently clobbering edits.
- **Claude Code Desktop integration**: `/md` side pane, inline "open in editor" links under completed `Write` and `Edit` tool calls, and a `--keep-alive` Preview relay for side-by-side editing.

> Note: EditInClaude 0.1.0 is Markdown/text-only (`.md`, `.markdown`, `.mdx`, `.txt`). The editor UI is available in English and Chinese and follows the browser language by default.

## Quick start

### Requirements

- **Node.js >= 22.12** (`.nvmrc` targets `24`)
- **Claude Code** (CLI or Desktop) for mod integration — optional if you run the editor standalone

### Install from source

EditInClaude is not published on npm yet. Clone the repository, build the web UI, and install the Claude Code mod:

```bash
git clone https://github.com/yixuanG/edit-in-claude.git
cd edit-in-claude
npm install
npm run build
npm run install-mod
```

`npm run install-mod` copies `mod/` into `~/.claude/dev-mods/<session>/edit-in-claude` for your most recent Claude Code session and writes `~/.claude/edit-in-claude/config.json` with this checkout's `server/index.mjs` and `node` paths.

To target a specific session:

```bash
npm run install-mod -- --list
npm run install-mod -- --session <session-id>
```

### First run in Claude Code

1. Reload your Claude Code session (or let the current turn finish) so the mod loads. It starts the local bridge on `127.0.0.1:4517` using the session's working directory as root.
2. Run `/md` (or `/md path/to/file.md`) in the chat to open the side pane, then click the editor link.
3. Optional — **Claude Code Desktop right-pane preview**: copy `.claude/launch.example.json` to `.claude/launch.json` and start the `md-editor` profile from the Preview pane. It runs `node server/index.mjs --keep-alive`, attaches to the bridge on `4517` (or relays if Preview assigns another port), and completes cookie auth via a 15-second `preview-arm` / `preview-claim` handshake.

### Standalone mode (without the mod)

```bash
EDIT_IN_CLAUDE_ROOT=~/notes npm start
```

The server binds `127.0.0.1:4517` and writes a per-run token to `~/.claude/edit-in-claude/token-4517` (mode `0600`). Open the URL with the token once to exchange it for an `HttpOnly` session cookie:

```bash
echo "http://127.0.0.1:4517/?t=$(cat ~/.claude/edit-in-claude/token-4517)"
```

## Usage

### Commands, shortcuts, and tools

| Interface | Trigger | Action |
| --- | --- | --- |
| Slash command | `/md` | Open the side pane (bridge status, current file, recent quotes, editor links) |
| Slash command | `/md <path>` | Select an existing file and open the side pane |
| Slash command | `/md --new <path>` | Create a new file and open the side pane |
| Slash command | `/md-locate <excerpt>` | Scroll to and flash a verbatim excerpt in the open file |
| Slash command | `/md-locate <file>:12-14` | Open `<file>` and highlight lines 12–14 (quote paths containing spaces) |
| Slash command | `/md-locate <file> <excerpt>` | Open `<file>` and highlight an excerpt |
| Agent tool | `md_locate` | Called by Claude to open a file and flash an edited passage or line range |
| Agent tool | `md_status` | Read-only diagnostics: mod build, parked quotes, and delivery reports |
| Editor shortcut | `⌘L` / `Ctrl+L` | Open the quote popover for the current selection |
| Quote popover | `Enter` / `⌘Enter` (`Ctrl+Enter`) | Insert quote into composer / send directly (send requires an instruction) |
| Quote popover | `Shift+Enter` / `Esc` | Insert newline / close popover |
| Editor shortcut | `⌘P` / `Ctrl+P` | Fuzzy quick open or create a file |
| Editor shortcut | `⌘S` / `Ctrl+S` | Save immediately (autosave also triggers 1.2s after edits) |
| Editor settings | Gear icon, top right | Theme (System / Light / Dark) and UI language (中文 / English), stored in this browser only |

The composer shows only a reference and your instruction:

```text
‹docs/plan.md:12-14› Tighten this section and add a rollback step.
```

When you send, the passage rides along as context for Claude. Delete the reference before sending and the passage stays out:

```xml
<selection_quote source="docs/plan.md" heading="## Rollout" lines="12-14" ref="‹docs/plan.md:12-14›">
Selected passage from the editor
</selection_quote>
```

## Configuration

| Environment variable | Default | Description |
| --- | --- | --- |
| `EDIT_IN_CLAUDE_ROOT` | `cwd` | Workspace directory for relative paths and file listing |
| `EDIT_IN_CLAUDE_PORT` | `4517` | Listen port on `127.0.0.1` (standalone server; the mod currently connects to `4517`) |
| `EDIT_IN_CLAUDE_TOKEN` | random per run | Fixed session token (still written to `~/.claude/edit-in-claude/token-<port>`) |
| `EDIT_IN_CLAUDE_SERVER` | `~/.claude/edit-in-claude/config.json` | Override the mod's path to `server/index.mjs` |
| `EDIT_IN_CLAUDE_NODE` | `config.json` (or `node`) | Override the `node` binary used by the mod |

Runtime files live in `~/.claude/edit-in-claude/` (`config.json` and per-port `token-<port>`).

## How it works

EditInClaude runs entirely on your machine across three layers:

- **`mod/`** (`mod/hooks/register.tsx`) — spawns `server/index.mjs` for the session's `cwd`, polls `/api/quotes` every 600ms, delivers quotes into the chat, and registers `/md`, `/md-locate`, `md_locate`, and `md_status`.
- **`server/`** (`server/index.mjs`) — Node.js HTTP + SSE bridge on `127.0.0.1:4517` serving `web/dist`, hash-checked file reads/writes, file watching, and the quote queue.
- **`web/`** (Vite + Milkdown Crepe) — browser editor with block-level byte preservation (`web/src/preserve.js`), Mermaid/LaTeX previews, and the `⌘L` quote popover.

See [ARCHITECTURE.md](ARCHITECTURE.md) for module boundaries and data flows, [docs/http-api.md](docs/http-api.md) for the HTTP/SSE contract, and [mod/README.md](mod/README.md) for mod details.

## Security

EditInClaude is a single-user local service and must never be exposed beyond loopback.

- **Loopback + Host guard**: binds `127.0.0.1` only and rejects requests whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`.
- **Per-run token + CSRF header**: API routes require the token from `~/.claude/edit-in-claude/token-<port>` (`0600`), exchanged once via `/?t=<token>` for an `HttpOnly; SameSite=Strict` cookie (or claimed via the 15s same-origin `preview-arm`/`preview-claim` handshake); mutating routes also require `x-edit-in-claude: 1`.
- **Extension checks + sandboxed rendering**: reads and writes allow only `.md`, `.markdown`, `.mdx`, and `.txt` after resolving symlinks (the token, not `EDIT_IN_CLAUDE_ROOT`, is the access boundary for absolute paths). Images from `/api/asset` carry `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` and `nosniff`; Mermaid runs with `securityLevel: 'strict'` and renders as an `<img>`.

See [SECURITY.md](SECURITY.md) for the full threat model, known limits, and vulnerability reporting.

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for local development (`npm start` + `npm run dev`), test suites (`npm test`, `npm run check`, `npm run smoke`, `claude plugin test mod`), and pull request guidelines, and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community expectations.

## License

[MIT](LICENSE)

> EditInClaude is an independent open-source project and is not affiliated with or endorsed by Anthropic.
