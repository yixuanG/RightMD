# RightMD

Live `.md` side editor inside your coding agent<br>
~~Window switching~~   ~~Copy-paste~~   ~~Drag & drop~~<br>
`⌘L` Point right at what needs fixing<br>
Point straight. Edit straight.

English | [简体中文](README.zh-CN.md)

[![CI](https://github.com/yixuanG/rightmd/actions/workflows/ci.yml/badge.svg)](https://github.com/yixuanG/rightmd/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.12-brightgreen.svg)](package.json)

A local-first WYSIWYG Markdown editor that sits beside the chat in your AI agent app. Select a passage, add an instruction, hand it to the agent, and jump to whatever it changed.

> 0.3.0 gives the project its new name, RightMD; the [changelog](CHANGELOG.md) lists the earlier ones. The installer migrates an existing setup.

![RightMD demo](docs/demo.gif)

*Native RightMD running inside dark-mode T3 Code: edit by hand with autosave, select two passages and press `⌘L` to stage native chips straight into the composer with zero copy-paste, then watch AI edits sync and flash live.*

> **Sister project: [RightHTML](https://github.com/yixuanG/RightHTML)** brings the same workflow to HTML — the page your agent wrote renders live beside the chat; click an element to select it, double-click to edit its text in place, or press `⌘L` to hand the agent its exact source lines. Same bridge, installer and harnesses; install both and they run side by side (ports 4517 and 4527).

## What it solves

When you write a spec or design doc with a coding agent, the file lives in one app and the conversation in another. You copy passages back and forth, describe where they are, and then search the file for what the agent changed. RightMD puts the editor next to the chat: you point at text instead of describing it, and the agent points back at its edits.

## Features

- **WYSIWYG editing** with [Milkdown Crepe](https://milkdown.dev/): tabs, `⌘P` quick open and create, heading outline, collapsible `<details>` toggles, read-only source view, Mermaid and LaTeX previews, autosave after 1.2 s.
- **Quote to chat (`⌘L`)**: select text, write one instruction. The agent gets the exact passage with its file, nearest heading and line range.
- **Jump back**: the agent calls `md_locate` after an edit; the editor opens the file, scrolls to the passage and flashes it.
- **Minimal diffs**: untouched blocks and YAML frontmatter are written back byte for byte; only edited blocks are re-serialized.
- **No silent overwrites**: every save is hash-checked. If the file changed on disk, you get a conflict bar with a diff instead.
- **Color schemes**: Neutral, Claude and Codex, each in light and dark. *Auto* (the default) matches the host app and falls back to Neutral.
- **English and Chinese UI**, following the browser language unless you pick one.

Files: `.md`, `.markdown`, `.mdx`, `.txt`.

## Which harness gets what

| Harness | Integration | How a quote reaches the agent |
| --- | --- | --- |
| **T3 Code** (Flagship) | Native Extension ([`t3code/`](t3code/README.md)): right panel, `/md`, `/md-locate`, `⌘⌥M`, zero port-4517 gateway | Native T3 composer chips (`Enter` queues, `⌘Enter` sends) + hover preview bar — zero copy-paste |
| Claude Code (CLI and Desktop) | Mod: `/md`, `/md-locate`, `md_locate`, `md_status` | A chip `Ⓣ Selection` in the prompt box; the passage is attached when you send |
| Codex (CLI and desktop) | MCP server: `md_open`, `md_locate`, `md_status`, `md_selection` | `⌘L` copies a reference; you paste it; the agent calls `md_selection` |
| Antigravity | MCP server, same four tools | Same as Codex |
| Other MCP clients | Manual stdio registration | Same as Codex |

The installer writes these integrations; not every harness has been verified end to end. Setup details per harness: [docs/harnesses.md](docs/harnesses.md).

## Quick start

### Install in T3 Code (Recommended)

No background HTTP gateway on port 4517 and no Node setup required:

1. Open **T3 Code Extensions.app** → **Settings → Extensions → Install from URL**, and paste:
   ```text
   https://yixuang.github.io/RightMD/extension/plugin.json
   ```
   Or download [`rightmd-t3code.zip`](https://yixuang.github.io/RightMD/extension/rightmd-t3code.zip) and click **Upload ZIP** (see [t3code/README.md](t3code/README.md) for local source builds).
2. Approve the permissions (`UI`, `Background server`, `T3 data`).
3. Click any `.md` file, press `⌘⌥M`, or type `/md` in chat.

### Prerequisites (Claude Code, Codex, Antigravity)

- Node.js 22.12 or later, with npm
- At least one harness from the table above. For the Claude Code plugin, Claude Code itself with the `claude` command on your `PATH` (the installer registers the plugin through it)
- Developed and tested on macOS

### Install

```bash
npx rightmd install
```

That is the whole install. It finds the harnesses on this machine and sets up each one. Because `npx` runs from npm's cache, which npm cleans, the installer first copies RightMD to `~/.rightmd/app/<version>/` and points every harness there. Or keep it as a global command:

```bash
npm install -g rightmd
rightmd install
```

Useful flags (the same for `npx rightmd …` and `rightmd …`):

```bash
rightmd install --harness codex   # claude | codex | antigravity | all
rightmd install --dry-run         # print what would change
rightmd uninstall                 # remove the integrations (takes --harness too)
```

The configs name the Node binary that ran the installer (if that one sits in npm's cache, the first Node.js 22.12 or later on your `PATH` instead). If you remove that Node version, run the installer again. To upgrade, run the install command of a newer version: earlier versions stay in `~/.rightmd/app` (about 9 MB each) so nothing still running from them loses its files; `rightmd uninstall` removes them all, or delete an old version folder yourself once nothing uses it.

### Install from source

```bash
git clone https://github.com/yixuanG/rightmd.git
cd rightmd
npm ci
npm run build
npm run install-harness            # takes the same flags, after --
```

The configs point at this checkout. If it moves, run the installer again.

**Upgrading from 0.1 or 0.2** (released under earlier names): run the install command. It replaces the earlier plugin, marketplace and MCP registrations with one RightMD entry (keeping the settings you added to an earlier MCP entry, such as its `env`), carries `config.json` over to `~/.rightmd/`, stops an editor bridge still running under the old name, and removes the old runtime folders when they hold only product files. Environment variables under the earlier names still work as fallbacks; `RIGHTMD_*` wins.

### First use in Claude Code

1. Start a new session, or run `/reload-plugins` in an open one.
2. Run `/md path/to/file.md`. On Desktop the file opens in the right-hand pane; in the terminal you get a status pane with a link to the editor.
3. Select text and press `⌘L`, type an instruction, press `Enter`. A chip `Ⓣ Selection` appears in the prompt box. The row above the prompt lists your chips. On Desktop, hovering a chip opens a card with the file name, the passage, a **⌖ Locate** button and a **✕ Remove** button. The plugin speaks the language set in the editor (English or Chinese), else your system's.
4. Send. The passage goes with the message as context. Delete the chip first and it stays out.

### First use in Codex, Antigravity and other MCP harnesses

1. Start a new agent session.
2. Ask the agent to open a file ("open docs/plan.md in the Markdown editor"). It calls `md_open` and returns a link; open it in the app's browser pane or your own browser.
3. Select text, press `⌘L`, type an instruction, press `Enter`. A line like this is copied:

   ```text
   ‹docs/plan.md:12-14› Tighten this section and add a rollback step.
   ```

4. Paste it into the chat. The agent calls `md_selection` with that reference to get the exact passage.

### Standalone

```bash
RIGHTMD_ROOT=~/notes rightmd start    # or npm start in a checkout
echo "http://127.0.0.1:4517/?t=$(cat ~/.rightmd/token-4517)"
```

Open the printed URL once; the token is exchanged for a session cookie.

## Usage

### Commands and tools

| Where | Command or tool | What it does |
| --- | --- | --- |
| Claude Code | `/md` | Open the editor on the last file |
| Claude Code | `/md <path>` · `/md --new <path>` | Open a file · create one |
| Claude Code | `/md --status` | Status pane: bridge, current file, recent quotes |
| Claude Code | `/md-locate <text>` | Flash a passage in the current file |
| Claude Code | `/md-locate <file>:12-14` · `/md-locate <file> <text>` | Open a file and flash lines or a passage (quote paths with spaces) |
| MCP | `md_open` | Open a file (optionally at a line, or create it); returns a link |
| MCP and Claude Code | `md_locate` | Show and flash an excerpt or line range |
| MCP and Claude Code | `md_status` | Bridge state, workspace, editors, pending quotes |
| MCP | `md_selection` | Resolve a `‹file:lines›` reference to the exact passage |
| CLI | `rightmd install` · `rightmd uninstall` | Configure or remove harnesses (flags above) |
| CLI | `rightmd start` · `rightmd mcp` | Run the bridge · run the MCP server over stdio |

### Editor shortcuts

| Shortcut | Action |
| --- | --- |
| `⌘L` / `Ctrl+L` | Quote the selection |
| `Enter` / `⌘Enter` | In the quote popover: add to chat (or copy the reference) / send now |
| `Shift+Enter` / `⌥Enter` | New line inside a table cell (`<br>`); in the quote popover, `Shift+Enter` adds a new line |
| `/toggle` | Insert a collapsible toggle (`<details>`); `Enter` in its title moves to the body, `⌘Enter` / `Ctrl+Enter` leaves it |
| `Esc` | Close the popover or dialog |
| `⌘P` / `Ctrl+P` | Quick open or create a file |
| `⌘S` / `Ctrl+S` | Save now |

**Send now** appears only when a Claude Code prompt box is connected. Appearance (System, Light, Dark), color scheme, text size (Small, Medium, Large), page width (Standard, Wide, Full) and language are in the gear menu at the top right and are stored in this browser only.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `RIGHTMD_ROOT` | working directory | Workspace root for relative paths and the file list |
| `RIGHTMD_PORT` | `4517` | Bridge port on `127.0.0.1` (the Claude Code mod always uses 4517) |
| `RIGHTMD_TOKEN` | random per run | Fixed session token |
| `RIGHTMD_SERVER` | from `config.json` | Path to `server/index.mjs` for the Claude Code mod |
| `RIGHTMD_NODE` | from `config.json`, else `node` | Node binary for the Claude Code mod |

Runtime files live in `~/.rightmd/`: `config.json` (written by the installer), `token-<port>` (mode `0600`) and, after an `npx` install, `app/<version>/`.

## How it works

- **`server/`**: a Node HTTP and SSE bridge on `127.0.0.1:4517`. It serves the editor, does hash-checked reads and writes, watches files and queues quotes. One bridge serves every session on the machine.
- **`web/`**: the editor (Vite, Milkdown Crepe), with block-level byte preservation and the `⌘L` popover.
- **`mod/`**: the Claude Code mod. It starts the bridge, puts quotes in the prompt box as chips and attaches them on send.
- **`adapters/mcp/`**: the MCP server for every other harness. It starts the bridge on the first tool call.

More: [ARCHITECTURE.md](ARCHITECTURE.md), [docs/http-api.md](docs/http-api.md), [mod/README.md](mod/README.md).

## Security

A single-user local service. It binds `127.0.0.1` only, checks the `Host` header, requires a per-run token (exchanged for an `HttpOnly` cookie) and a CSRF header on writes, and reads or writes only the four text extensions above after resolving symlinks. Do not expose it beyond loopback. Threat model, known limits and reporting: [SECURITY.md](SECURITY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for local development and tests (`npm test`, `npm run check`, `npm run smoke`, `claude plugin test mod`), and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)

> RightMD is an independent open-source project. It is not affiliated with or endorsed by Anthropic or OpenAI.
