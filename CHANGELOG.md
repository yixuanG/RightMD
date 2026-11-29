# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-11-29

Renamed EditInClaude to **MarkItRight**. The installers replace legacy harness
registrations and remove the old runtime directory when it contains only product
files. Browser preferences migrate on first load, and legacy environment variable
names remain silent fallbacks for this release.

### Changed

- Quotes no longer paste a `<selection_quote>` block into the prompt box. The box
  shows a short reference (`‹docs/plan.md:12-14›`) with the instruction, and the
  passage is attached as context when that prompt is sent.
- Headings use the system sans font instead of a serif stack.
- Theme changes (including the system switching light/dark) redraw code blocks
  and Mermaid diagrams in place instead of reloading the page.

### Fixed

- "Send now" attaches the selected passage to that message: it submits the
  whole quote again, since a mod's own submissions skip its prompt.submit hook.
- A staged quote older than 24 hours is no longer attached.
- `POST /api/root` with an empty or missing root returns 400 instead of
  switching to the server's own working directory.
- `POST /api/locate` refuses line 0 and reversed ranges.
- Code-block buttons ("Copy", language search) follow the UI language.

### Added

- Settings menu (theme, language), English UI, Claude-aligned palette.

### Added (Claude Desktop)

- Claude Desktop: the editor is the default Markdown editor of the right-hand pane. A
  click on a `.md` link in a reply, `/md <path>`, and Claude showing a `.md` file in the
  file pane open it in the app's built-in browser, at the linked line. `/md --status`
  opens the status pane.
- `md_status` reports where the server starts from.

### Fixed (Claude Desktop)

- The mod read `HOME` from `$.process.hookEnv()`, which carries only Claude's own
  variables, so it never found its config or token and the server did not start. It
  reads the session environment now, finds the server beside the mod or from the
  config, and finds a recent Node on its own.
- `install-mod` replaces the installed copy on every run, so edits to `mod/` reach sessions.
- Relative images in the first file opened after a page load, or after switching to a
  file in another folder, resolved against the wrong file (or none) and broke.
- Opening a file at a line from the chat while the editor showed another file switched
  files but lost the jump: the mod now sends one `/api/locate`, which answers with the
  file and how many editors it reached.
- A jump scrolls again once images above the passage finish loading.

## [0.1.0] - 2026-11-28

First public snapshot, published as **EditInClaude** (`edit-in-claude`).

### Added

- WYSIWYG Markdown editor (Milkdown Crepe) served from a local `127.0.0.1` bridge.
- Select text → "AI 编辑" (⌘L): deliver a `<selection_quote>` plus an instruction
  into the Claude Code chat, insert or send.
- `/md`, `/md-locate`, the `md_locate` tool and the side pane from the mod.
- File tabs, ⌘P quick open (with create), heading outline, source view.
- Byte-preserving save: untouched blocks round-trip exactly; edited blocks only.
- Hash-based conflict detection with diff, take-disk, and force options.
- Live external-change sync over SSE.
- Mermaid and LaTeX preview.
- Desktop right-pane preview through a keep-alive relay with its own session.
- Per-run session token, cookie handshake, Host guard, extension and symlink checks.

### Upgrading from a pre-release `md-bridge` install

`npm run install-mod` removes the old `md-bridge` mod from the session. If a
`md-bridge` server still holds port 4517, stop it (`lsof -ti tcp:4517 | xargs kill`)
and reload the session. The old `~/.claude/md-bridge/` directory can be deleted.

[0.2.0]: https://github.com/yixuanG/markitright/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/yixuanG/markitright/releases/tag/v0.1.0
