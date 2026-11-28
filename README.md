# EditInClaude

[![CI](https://github.com/OWNER/REPO/actions/workflows/ci.yml/badge.svg)](https://github.com/OWNER/REPO/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Local-first Markdown side editor for coding agents (currently built for Claude Code). Select text in a WYSIWYG editor, send it with a one-line instruction into the chat, and jump straight back to every edit.

![editor](docs/editor.png)

> 0.1.0 is Markdown-only by design. The bridge itself (quotes, hash-checked saves, file watching, locate) is format-neutral, so plain text and other prose markup can follow without changing the protocol. The editor UI is in Chinese for now.

## Why

- **Selection-to-chat quoting**: highlight any passage, press `⌘L`, add a one-line instruction. It lands in Claude Code as a structured `<selection_quote>` block with file path, heading, and line range — inserted into the composer, sent directly, or attached to your next message if the desktop composer refuses direct fill.
- **Agent-to-editor jump-back**: after the agent edits a file, `/md-locate` or the `md_locate` tool opens the document if needed, scrolls to the changed excerpt or line range, and flashes it.
- **Byte-exact preservation**: untouched Markdown blocks and YAML frontmatter are written back byte-for-byte; only edited blocks are re-serialized, keeping diffs minimal.
- **Conflict-safe local sync**: every write is checked against its `baseHash` under a per-path lock. External edits stream in over SSE, and concurrent edits surface a diff bar (load disk vs. overwrite) instead of silently clobbering work.

## Features

- **Editor**: [Milkdown Crepe](https://milkdown.dev/) WYSIWYG editing, file tabs (saves before switching), `⌘P` fuzzy quick open with file creation, heading outline, read-only source view showing the exact save output, live Mermaid previews, LaTeX math, dark/light theme, 1.2s autosave.
- **Agent bridge**: `⌘L` quote popover, `/md` side pane, `md_locate` and `md_status` tools, inline "open in editor" links under Claude Desktop `Write`/`Edit` calls, and a Desktop Preview relay (`--keep-alive`) for side-by-side chat and editing.
- **Sync & safety**: SSE file watching, hash-checked writes, strict extension allowlist (`.md`, `.markdown`, `.mdx`, `.txt`) with symlink target checks, per-run loopback token auth.

| Action | Shortcut |
| --- | --- |
| Quote selection into chat (AI 编辑) | `⌘L` / `Ctrl+L` |
| Insert quote into composer / send directly | `Enter` / `⌘Enter` (`Ctrl+Enter`) |
| Newline / close quote popover | `Shift+Enter` / `Esc` |
| Quick open or create file | `⌘P` / `Ctrl+P` |
| Save immediately | `⌘S` / `Ctrl+S` |

## Quick start

Requires **Node.js 22.12+** (`.nvmrc` targets 24).

```bash
git clone https://github.com/OWNER/REPO.git
cd REPO
npm ci
npm run build
EDIT_IN_CLAUDE_ROOT=~/notes npm start
```

On startup the server listens on `127.0.0.1:4517` and writes a per-run token to `~/.claude/edit-in-claude/token-4517` (mode `0600`). Open the token URL once:

```bash
cat ~/.claude/edit-in-claude/token-4517
# http://127.0.0.1:4517/?t=<the token>
```

The first visit exchanges `?t=<token>` for an `HttpOnly` session cookie and strips the token from the URL. Without the cookie or the header, every `/api` call returns `401`.

### Install the Claude Code mod

Connecting to a chat is optional — the server works standalone.

```bash
npm run install-mod                  # newest Claude Code session
npm run install-mod -- --list        # list detected session folders
npm run install-mod -- --session ID  # a specific session
```

This copies `mod/` into `~/.claude/dev-mods/<session>/edit-in-claude` and writes `~/.claude/edit-in-claude/config.json` with this checkout's `server/index.mjs` and `node` paths. Reload the session (or let the current turn finish) to activate it; the mod then starts the bridge with the session's working directory as root.

## Using it from the chat

| Command / Tool | Purpose |
| --- | --- |
| `/md` | Open the mod's side pane: bridge status, current file, recent quotes, editor links |
| `/md <path>` | Select an existing file and open the pane |
| `/md --new <path>` | Create a file and open the pane |
| `/md-locate <excerpt>` | Scroll to and flash a verbatim excerpt in the open file |
| `/md-locate <file>:12-14` | Open `<file>` and highlight lines 12–14 (quote paths with spaces) |
| `/md-locate <file> <excerpt>` | Open `<file>` and highlight an excerpt |
| `md_locate` (tool) | Claude jumps the editor to a passage after editing |
| `md_status` (tool) | Read-only diagnostics: build, parked quotes, delivery reports |

Quotes arrive in the chat as:

```xml
<selection_quote source="docs/plan.md" heading="## Rollout" lines="12-14">
Selected passage from the editor
</selection_quote>
Tighten this section and add a rollback step.
```

- **Side pane and inline links**: `/md` opens the pane beside the chat. On Claude Desktop, completed `Write` / `Edit` calls on editable files also get an inline "open in editor" link.
- **Desktop right pane**: copy `.claude/launch.example.json` to `.claude/launch.json`, then start the `md-editor` profile from the Preview pane. It runs `node server/index.mjs --keep-alive`, attaches to the bridge on 4517 (or relays if Preview assigns another port), and completes cookie auth through a 15-second `preview-arm` / `preview-claim` handshake.

## How it works

Three local layers, no cloud service:

- **`mod/`** (`mod/hooks/register.tsx`) — starts the bridge against the session's `cwd`, polls `/api/quotes` every 600ms, delivers quotes into the chat, and registers `/md`, `/md-locate`, `md_locate`, `md_status`.
- **`server/`** (`server/index.mjs`) — Node HTTP + SSE on `127.0.0.1:4517`: serves `web/dist`, hash-checked reads and writes, file watching, the quote queue.
- **`web/`** (Vite + Milkdown Crepe) — the editor, byte-level preservation (`web/src/preserve.js`), Mermaid/LaTeX previews, and the `⌘L` quote popover.

See [ARCHITECTURE.md](ARCHITECTURE.md) for module boundaries and data flows, and [docs/http-api.md](docs/http-api.md) for the HTTP and SSE contract.

## Security

A single-user local service; never expose it beyond loopback. See [SECURITY.md](SECURITY.md) for the threat model and reporting.

- **Loopback only, Host-checked**: binds `127.0.0.1` and rejects any request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding).
- **Per-run token and CSRF header**: every `/api` route needs the token from `~/.claude/edit-in-claude/token-<port>` (`0600`), exchanged once via `/?t=<token>` for an `HttpOnly; SameSite=Strict` cookie; mutations also need `x-edit-in-claude: 1`.
- **Scoped files, sandboxed rendering**: only `.md`, `.markdown`, `.mdx`, `.txt` inside the workspace root, with symlinks resolved before the extension check. Images from `/api/asset` carry a `default-src 'none'; sandbox` CSP and `nosniff`; Mermaid runs with `securityLevel: 'strict'` and is displayed as an `<img>`.

## Development

Run the bridge and Vite in separate terminals:

```bash
npm start    # 127.0.0.1:4517 — API + built web/dist
npm run dev  # localhost:4518 — HMR, proxies /api to 4517
```

Open `http://localhost:4517/?t=<token>` once to store the host-scoped cookie, then work at `http://localhost:4518/`.

| Command | Purpose |
| --- | --- |
| `npm test` | Server integration tests (temp workspace, random port) and byte-preservation tests |
| `npm run check` | Build `web/dist`, then run `npm test` |
| `npm run smoke` | Drive the real UI in headless Chrome (needs Chrome; not in CI) |
| `claude plugin test mod` | Mod hook tests (needs the Claude Code CLI) |

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `EDIT_IN_CLAUDE_ROOT` | `cwd` | Workspace directory served by the bridge |
| `EDIT_IN_CLAUDE_PORT` | `4517` | Listen port on `127.0.0.1` |
| `EDIT_IN_CLAUDE_TOKEN` | random per run | Fixed session token (still written to the token file) |
| `EDIT_IN_CLAUDE_SERVER` | `config.json` | Override the mod's path to `server/index.mjs` |
| `EDIT_IN_CLAUDE_NODE` | `config.json` | Override the mod's `node` binary |

## Contributing

Small, focused pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, the mod reload workflow and PR rules; [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) covers community expectations.

## License

[MIT](LICENSE)
